"""The drip bot: poll Telegram, answer commands, grade replies, and send cards on schedule.

Synchronous and step-driven (`step` = one long poll, the updates it returned, then one scheduling
tick), so tests drive it with a fake transport and a fixed clock. State is one small document
(`drip/state`); each card sent is its own document (`drip/card-<n>`). Only the configured chat
is served; before one is configured, /start replies with the chat id to put in the env. A message
with no question open continues with the tutor about the last card until the next card.
"""
import asyncio
import base64
import html
import datetime as dt
import logging
import os
import random
import threading
import time

import httpx

from .. import config, fasanara, llm
from ..knowledge_base import api as kb_api, catalog as kcat, model as kmodel
from . import assess, cards, context, telegram

log = logging.getLogger(__name__)
RUNNING = None   # the bot the app's background task runs, for /api/drip/opened
SLEEP_RECHECK = 30 * 60
COLL = 'drip'
SOURCE = 'telegram'
CLOSED = 'That card has closed, /next for a new one'   # the toast for a tap on a card that no longer takes one


def configured():
    return bool(config.TELEGRAM_BOT_TOKEN)


class Bot:
    def __init__(self, store, tg=telegram, clock=time.time, rng=None):
        self.store, self.tg, self.clock, self.rng = store, tg, clock, rng or random.Random()
        self.lock = threading.RLock()   # the poll loop and web requests (nudge) share the state
        self.chat = str(config.TELEGRAM_CHAT_ID or '')
        saved = store.get_knowledge(COLL, 'state') or {}
        self.state = {'offset': 0, 'n': 0, 'pending': None, 'paused': False, 'next_at': None, 'day': None,
                      'sent': 0, 'answered': 0, 'right': 0, **{k: v for k, v in saved.items() if k != '_key'}}

    # ---- plumbing -------------------------------------------------------------------
    def tz(self):
        return cards.tz_for(self.store.get_settings())

    def save(self):
        self.store.put_knowledge(COLL, 'state', self.state)

    def card(self, n):
        return self.store.get_knowledge(COLL, f'card-{n}')

    def put_card(self, c):
        self.store.put_knowledge(COLL, f'card-{c["n"]}', c)

    def say(self, text, buttons=None):
        """`buttons`: one row of (label, data), or a list of such rows."""
        params = {'chat_id': self.chat, 'text': text, 'parse_mode': 'HTML', 'disable_web_page_preview': True}
        if buttons:
            rows = buttons if isinstance(buttons[0], list) else [buttons]
            params['reply_markup'] = {'inline_keyboard': [[{'text': t, 'url': d} if d.startswith('https://') else
                                                           {'text': t, 'callback_data': d} for t, d in row] for row in rows]}
        return self.tg.call('sendMessage', **params)

    @staticmethod
    def card_buttons(c):
        """A letter per option (when the card has them), then Show answer and Skip."""
        base = [('Show answer', f'reveal:{c["n"]}'), ('Skip', f'skip:{c["n"]}')]
        if not c.get('options'):
            return base
        return [[(cards.LETTERS[i], f'pick:{c["n"]}:{i}') for i in range(len(c['options']))], base]

    def roll_day(self, now):
        today = cards.local_day(now, self.tz())
        if self.state['day'] != today:
            self.state.update(day=today, sent=0, answered=0, right=0, sleep=None, sleep_checked=0, next_at=None)

    # ---- the loop ---------------------------------------------------------------------
    def step(self, poll=telegram.POLL):
        updates = self.tg.call('getUpdates', offset=self.state['offset'], timeout=poll,
                               allowed_updates=['message', 'callback_query'])
        with self.lock:
            self._process(updates)

    def _process(self, updates):
        self.roll_day(self.clock())
        for u in updates:
            self.state['offset'] = u['update_id'] + 1
            q = u.get('callback_query') or {}
            # one person, a handful of updates a day, and the app's logs only show warnings: keep a trace of each
            log.warning('Drip update %s: %s', u['update_id'], f'tap {q.get("data")!r}' if q else
                        ','.join(k for k in u if k != 'update_id'))
            try:
                self.handle(u)
            except Exception:
                log.exception('Drip update failed')
        if updates:
            self.save()
        self.tick()

    def tick(self):
        if not self.chat:
            return
        now = self.clock()
        self.roll_day(now)
        self.refresh_sleep(now)
        self.bedtime(now)
        if self.state['pending'] is not None:
            c = self.card(self.state['pending'])
            if c and c['status'] == 'pending' and now - c['sent_at'] > cards.EXPIRE:
                self.close(c, 'expired', now)
            else:
                return
        if self.state['paused']:
            return
        eased, focus = self.eased(), self.focus()
        if eased != bool(self.state.get('eased')):
            self.state.update(eased=eased, next_at=None)   # re-space the day at the new pace
            if eased:
                self.say(cards.EASED_TEXT)
            self.save()
        if focus != bool(self.state.get('focus')):
            self.state.update(focus=focus, next_at=None)   # the Fasanara focus changes the pace
            self.save()
        local = dt.datetime.fromtimestamp(now, self.tz())
        if self.state['next_at'] is None:
            self.state['next_at'] = cards.next_send(local, self.per_day(), config.DRIP_WINDOW, self.rng).timestamp()
            self.save()
        if now >= self.state['next_at']:
            self.send_card(now)
            self.state['next_at'] = cards.next_send(local, self.per_day(), config.DRIP_WINDOW, self.rng).timestamp()
            self.save()

    def send_podcast(self):
        """Make today's episode off the poll loop, then send it as audio."""
        def work():
            from .. import podcast
            try:
                path = podcast.make(self.store)
                with open(path, 'rb') as fh:
                    data = fh.read()
                day = os.path.basename(path)[:-4]
                name = podcast.title(self.store, dt.date.fromisoformat(day))
                with self.lock:
                    self.tg.upload('sendAudio', 'audio', f'senpai-{day}.mp3', data, 'audio/mpeg', chat_id=self.chat,
                                   title=name, performer='Ripple After Dark' if 'Senpai daily' not in name
                                   else 'Leetcode Senpai')
            except Exception as e:
                log.warning('Podcast failed', exc_info=True)
                with self.lock:
                    self.say(f'Could not make the episode: {html.escape(str(e))}')
        t = threading.Thread(target=work, name='podcast', daemon=True)
        t.start()
        return t

    def bedtime(self, now):
        """Once a day after DRIP_BEDTIME: if you missed anything today, a link to go over it."""
        if not config.DRIP_BEDTIME or self.state['paused'] or self.focus() or self.state.get('bedtime_day') == self.state['day']:
            return
        start, _ = cards.window(config.DRIP_BEDTIME + '-23:59')
        local = dt.datetime.fromtimestamp(now, self.tz())
        if local.hour * 60 + local.minute < start:
            return
        from ..feed import tonight_points   # feed imports drip.cards; import here to keep the layers one way
        missed = tonight_points(self.store, now)
        self.state['bedtime_day'] = self.state['day']
        self.save()
        if missed:
            self.say(cards.bedtime_text(len(missed)), [('Go over them', f'{config.APP_URL}/feed?set=tonight&n={min(10, len(missed))}')])

    # ---- updates ----------------------------------------------------------------------
    def handle(self, u):
        if 'callback_query' in u:
            q = u['callback_query']
            if str(q['message']['chat']['id']) != self.chat:
                return
            data = q.get('data', '')
            toast = None
            try:
                toast = self.button(data)
            finally:   # always answer, or the tap's spinner hangs; a stale query id must not drop the tap
                self.answer_tap(q, toast)
            if toast:
                log.warning('Drip tap %r ignored: %s', data, toast)
            return
        m = u.get('message') or {}
        chat = str((m.get('chat') or {}).get('id', ''))
        text = (m.get('text') or '').strip()
        if not self.chat:
            if text.startswith('/start'):
                self.tg.call('sendMessage', chat_id=chat, text=f'Your chat id is {chat}. Set TELEGRAM_CHAT_ID={chat} in the app env to turn the drip on.')
            return
        if chat != self.chat:
            return
        if text.startswith('/'):
            word, *args = text.split()
            return self.command(word.split('@')[0].lower(), args)
        if m.get('voice'):
            text = self.transcribe(m['voice'])
            if text is None:
                return
        if text:
            self.answer(text)

    def answer_tap(self, q, toast=None):
        """Acknowledge a button tap (with a short toast when it did nothing). Telegram refuses a query older
        than about 15 seconds; that is logged and ignored, since the tap itself has been handled."""
        try:
            params = {'text': toast} if toast else {}
            self.tg.call('answerCallbackQuery', callback_query_id=q['id'], **params)
            msg = q.get('message') or {}
            if toast and msg.get('message_id'):   # a closed card keeps no buttons to tap
                self.tg.call('editMessageReplyMarkup', chat_id=self.chat, message_id=msg['message_id'],
                             reply_markup={'inline_keyboard': []})
        except Exception:
            log.warning('Drip could not answer a tap', exc_info=True)

    def focus(self):
        return fasanara.focused(self.store.get_settings())

    def usual_per_day(self):
        """The questions a day you asked for; with the Fasanara focus on, `fasanara.PACE` times that."""
        n = cards.clamp_per_day(self.state.get('per_day') or config.DRIP_PER_DAY)
        return n * fasanara.PACE if self.focus() else n

    def per_day(self):
        """Today's pace: the usual one, lighter after a poor night, and one a day while cards go unanswered."""
        if self.eased():
            return 1
        usual = self.usual_per_day()
        return max(1, round(usual * cards.sleep_factor(self.state.get('sleep'))))

    def eased(self):
        n = self.state.get('n') or 0
        recent = [self.card(k) or {} for k in range(n, max(0, n - cards.UNANSWERED_EASE - 1), -1)]
        return cards.unanswered_streak(recent) >= cards.UNANSWERED_EASE

    def refresh_sleep(self, now):
        """Last night appears in Sundial once Oura syncs after waking, so from 05:00 look every
        SLEEP_RECHECK until it does. Midnight is too early: the night hasn't happened yet."""
        if not config.SUNDIAL_URL or self.state.get('sleep') or now - (self.state.get('sleep_checked') or 0) < SLEEP_RECHECK:
            return
        if dt.datetime.fromtimestamp(now, self.tz()).hour < 5:
            return
        self.state['sleep_checked'] = now
        self.state['sleep'] = self.load_sleep(self.state['day'])
        if self.state['sleep'] and self.per_day() < self.usual_per_day():
            self.state['next_at'] = None   # space the rest of the day at the lighter pace
        self.save()

    def load_sleep(self, today):
        """Last night from Sundial, once a day. Any failure means no adjustment."""
        if not config.SUNDIAL_URL:
            return None
        try:
            r = httpx.get(f'{config.SUNDIAL_URL}/api/coach/days', params={'start': today, 'end': today}, timeout=15)
            r.raise_for_status()
            sleep = (r.json() or [{}])[-1].get('sleep') or {}
            out = {k: sleep.get(k) for k in ('asleep_min', 'score', 'readiness')}
            return out if any(v is not None for v in out.values()) else None
        except Exception:
            log.warning('Drip could not read sleep from Sundial', exc_info=True)
            return None

    def command(self, cmd, args=()):
        now = self.clock()
        self.roll_day(now)
        if cmd in ('/start', '/help'):
            self.say(cards.HELP)
        elif cmd == '/next':
            pending = self.card(self.state['pending']) if self.state['pending'] is not None else None
            if pending and pending['status'] == 'pending':
                self.say('Still waiting on this one:\n\n' + pending['text'], self.card_buttons(pending))
            else:
                self.send_card(now)
        elif cmd == '/pause':
            self.state['paused'] = True
            self.say("Paused. Nobody will bother you. /resume when you're ready.")
        elif cmd == '/resume':
            self.state.update(paused=False, next_at=None)
            self.say("Back on! The next question will turn up later today.")
        elif cmd == '/podcast':
            self.say("On it: making today's episode. About a minute.")
            self.send_podcast()
        elif cmd in ('/frequency', '/freq'):
            n = cards.parse_per_day(args[0]) if args else None
            if args and n is None:
                self.say(f'Send a number from {cards.PER_DAY_MIN} to {cards.PER_DAY_MAX}, like /frequency 8.')
            elif n is None:
                self.say(cards.frequency_text(self.usual_per_day(), config.DRIP_WINDOW, current=True))
            else:
                self.state.update(per_day=n, next_at=None)
                self.say(cards.frequency_text(self.usual_per_day(), config.DRIP_WINDOW))
        elif cmd == '/stats':
            c, _, states, seen, mis = kb_api.evidence(self.store, now)
            summary = kmodel.summary(c, states, seen, mis, now)
            note = cards.sleep_text(self.state.get('sleep'), self.per_day(), self.usual_per_day())
            self.say(cards.stats_text(summary, self.state['sent'], self.state['answered'], self.state['right'], self.state['paused'], note))
        else:
            self.say(cards.HELP)
        self.save()

    def button(self, data):
        parts = data.split(':')
        if len(parts) < 2 or not parts[1].isdigit():
            return CLOSED
        c, now = self.card(int(parts[1])), self.clock()
        if not c:
            return CLOSED
        point = self.point(c)
        if parts[0] == 'skip' and c['status'] == 'pending':
            self.close(c, 'skipped', now)
            self.say(cards.moment_text(point, 'skip', c['n']) if point else 'Skipped. It will come back another time.')
        elif parts[0] == 'pick' and len(parts) == 3 and parts[2].isdigit() and c['status'] == 'pending' and point and c.get('options'):
            pick = int(parts[2])
            if pick >= len(c['options']):
                return CLOSED
            right = pick == c['answer']
            self.record(c, point, right, 'recognise', f'tapped {cards.LETTERS[pick]}: {c["options"][pick]}', now)
            if right and c.get('gap'):
                kb_api.resolve_open(self.store, point['id'], now, 'Picked the right answer on Telegram.', kind='gap')
            feedback = cards.choice_text(c, pick, point)
            c.update(status='answered', verdict='right' if right else 'wrong', picked=pick, answered_at=now,
                     answer=c['options'][pick], feedback=c.get('why') or '')
            self.put_card(c)
            self.state['right'] += right
            self.save()
            self.say(feedback)
        elif parts[0] == 'reveal' and c['status'] == 'pending' and point:
            c.update(status='revealed', revealed_at=now)
            self.put_card(c)
            self.state['pending'] = None
            self.save()
            self.say(cards.reveal_text(point, c.get('focus'), c['n']), [('I knew it', f'self:{c["n"]}:1'), ('I did not', f'self:{c["n"]}:0')])
        elif parts[0] == 'self' and len(parts) == 3 and c['status'] in ('revealed', 'pending') and point:
            knew = parts[2] == '1'
            self.record(c, point, knew, cards.depth(point) if knew else 'recall', f'self-graded: {"knew it" if knew else "did not"}', now)
            if knew and c.get('gap'):
                kb_api.resolve_open(self.store, point['id'], now, 'Marked as known on Telegram.', kind='gap')
            c.update(status='answered', verdict='right' if knew else 'wrong', self_graded=True)
            self.put_card(c)
            self.state['right'] += knew
            self.save()
            self.say(cards.moment_text(point, 'knew' if knew else 'missed', c['n']))
        else:
            return CLOSED

    def transcribe(self, voice):
        if not llm.enabled(self.store.get_settings()):
            self.say("Voice notes need the model, which isn't connected right now. Could you type it instead?")
            return None
        try:
            audio = self.tg.download(voice['file_id'])
            text = llm.transcribe(base64.b64encode(audio).decode(), 'ogg', 'en')
        except Exception:
            log.warning('Drip voice download failed', exc_info=True)
            text = None
        if not text:
            self.say("Sorry, I couldn't make that out. Try again, or type it?")
            return None
        self.say(f'🎙️ {html.escape(text)}')
        return text

    # ---- cards --------------------------------------------------------------------------
    def point(self, c):
        if fasanara.is_point(c['point']):
            return fasanara.point(c['point'])
        pid = kcat.canonical(kcat.CATALOG, c['point'])
        return kcat.CATALOG['points'].get(pid) if pid else None

    def in_window(self, now):
        start, end = cards.window(config.DRIP_WINDOW)
        local = dt.datetime.fromtimestamp(now, self.tz())
        return start <= local.hour * 60 + local.minute < end

    def nudge(self, name):
        """An app was just opened on the phone: maybe send a question about how it works."""
        with self.lock:
            now = self.clock()
            self.roll_day(now)
            app = context.find(name)
            pending = self.card(self.state['pending']) if self.state['pending'] is not None else None
            pending = pending if pending and pending['status'] == 'pending' else None
            ok, why = context.decide(app, self.state, pending['sent_at'] if pending else None, now, self.in_window(now))
            if not ok or not self.chat:
                return {'sent': False, 'reason': why if ok is False else 'no chat configured'}
            if pending:
                self.close(pending, 'replaced', now)
            c = self.send_card(now, app=app)
            if not c:
                return {'sent': False, 'reason': 'nothing to ask about it yet'}
            context.remember(self.state, app, now)
            self.save()
            return {'sent': True, 'reason': 'ok', 'point': c['point']}

    def send_fasanara(self, now):
        """A multiple choice question from the take-home bank. Marked like any other, but nothing goes into the
        knowledge base."""
        asked = self.state.setdefault('fasanara', {})
        point = fasanara.pick(asked, self.rng, fasanara.progress(self.store))
        self.state['n'] += 1
        n = self.state['n']
        composed = {'question': point['prompt'], 'lead': point['subtopic'], 'options': point['options']}
        c = {'n': n, 'point': point['id'], 'reason': 'fasanara', 'text': cards.card_text(point, composed=composed),
             'sent_at': now, 'status': 'pending', 'app': None, 'ask': point['prompt'], 'options': point['options'],
             'answer': point['answer'], 'why': point['why']}
        msg = self.say(c['text'], self.card_buttons(c))
        c['message_id'] = (msg or {}).get('message_id')
        self.put_card(c)
        asked[point['slug']] = now
        self.state.update(pending=n, sent=self.state['sent'] + 1)
        self.save()
        return c

    def send_card(self, now, app=None):
        self.roll_day(now)
        if self.focus():
            return self.send_fasanara(now)
        cat, evs, states, seen, mis = kb_api.evidence(self.store, now)
        mis = [m for m in mis if not kb_api.parked(m, now)]   # resting gaps are not asked about
        known = cards.met(evs, SOURCE)
        quiet = cards.ignored_gaps([self.card(k) or {} for k in range(self.state['n'], max(0, self.state['n'] - 10), -1)])
        if app:
            point, reason = context.pick(cat, states, seen, mis, now, app, cards.COOLDOWN, set(cat['points']) - known)
        else:
            point, reason = cards.pick(cat, states, seen, mis, now, self.rng, quiet=quiet, met=known)
        if not point:
            return None
        self.state['n'] += 1
        n = self.state['n']
        gap = cards.open_gap(mis, point['id'], quiet)
        if gap:
            reason = 'gap'
        ask, line = (gap['ask'] if gap else None), (app['line'] if app else None)
        recent = [(self.card(k) or {}).get('lead') for k in range(n - 1, max(0, n - 6), -1)]
        beliefs = [m['text'] for m in mis if m.get('kind', 'belief') == 'belief' and m.get('point') == point['id'] and m.get('text')]
        composed = assess.compose(self.store, point, reason, ask, line, recent, choice=self.rng.random() >= cards.OPEN_SHARE,
                                  focus=gap['text'] if gap else None, beliefs=beliefs, rng=self.rng)
        text = cards.card_text(point, ask, line, composed)
        c = {'n': n, 'point': point['id'], 'reason': reason, 'text': text, 'sent_at': now, 'status': 'pending',
             'app': app['name'] if app else None}
        if composed:   # the grader judges a typed answer against the question as it was asked
            c.update(ask=composed['question'], lead=composed['lead'],
                     **{k: composed[k] for k in ('options', 'answer', 'why') if k in composed})
        if gap:
            c.update(gap=gap['_key'], ask=c.get('ask') or gap['ask'], focus=gap['text'])
        msg = self.say(text, self.card_buttons(c))
        c['message_id'] = (msg or {}).get('message_id')
        self.put_card(c)
        self.state.update(pending=n, sent=self.state['sent'] + 1)
        self.save()
        return c

    def answer(self, text):
        now = self.clock()
        c = self.card(self.state['pending']) if self.state['pending'] is not None else None
        if not c or c['status'] != 'pending':
            return self.talk(text, now)
        point = self.point(c)
        if not point:
            self.close(c, 'expired', now)
            return
        grade = self.grade(point, text, c.get('ask'), c.get('focus'))
        if grade is None:
            c.update(answer=text[:2000])
            self.put_card(c)
            return self.button(f'reveal:{c["n"]}')
        verdict, clean = grade['verdict'], grade['verdict'] == 'right'
        self.record(c, point, clean, cards.depth(point), text[:500], now, partial=verdict == 'partly')
        if not fasanara.is_point(point['id']):
            assess.consequences(self.store, SOURCE, f'card-{c["n"]}', point, grade, text, now, 'on Telegram')
        c.update(status='answered', answer=text[:2000], verdict=verdict, feedback=grade['feedback'], answered_at=now)
        self.put_card(c)
        self.state.update(pending=None, right=self.state['right'] + clean)
        self.save()
        self.say(cards.result_text(verdict, grade['feedback'], point))

    def grade(self, point, text, ask=None, focus=None):
        return assess.grade(self.store, point, text, ask, focus)

    def talk(self, text, now):
        """A message with no question open: carry on the chat with the tutor about the last card, until the
        next card arrives. The model sees that card's exchange only (assess.chat)."""
        c = self.card(self.state['n']) if self.state['n'] else None
        point = self.point(c) if c else None
        if not point:
            return self.say("Nothing's open right now. /next if you fancy one.")
        self.tg.call('sendChatAction', chat_id=self.chat, action='typing')
        turns, text = c.get('chat') or [], text[:2000]
        reply = assess.chat(self.store, c, point, turns + [{'role': 'user', 'text': text}])
        if not reply:
            return self.say("Nothing's open right now. /next if you fancy one.")
        c['chat'] = turns + [{'role': 'user', 'text': text, 'at': now}, {'role': 'assistant', 'text': reply, 'at': now}]
        self.put_card(c)
        self.say(cards.chat_text(point, reply))

    def record(self, c, point, clean, depth, note, now, partial=False):
        if fasanara.is_point(point['id']):
            fasanara.record(self.store, point['slug'], clean, now)   # shared with the practice page
        else:
            kb_api.write_events(self.store, SOURCE, [{'key': f'card-{c["n"]}', 'points': [point['id']], 'clean': clean,
                                                      'partial': partial and not clean, 'depth': depth, 'strength': 'soft',
                                                      'note': note, 'ref': f'card-{c["n"]}'}], now)
        self.state['answered'] += 1
        if self.state['pending'] == c['n']:
            self.state['pending'] = None
        self.save()

    def close(self, c, status, now):
        """A card nobody answered: it was still shown, so it counts as an exposure."""
        if not fasanara.is_point(c['point']):
            kb_api.write_events(self.store, SOURCE, [{'key': f'card-{c["n"]}-shown', 'kind': 'exposure', 'points': [c['point']]}], now)
        c.update(status=status, closed_at=now)
        self.put_card(c)
        if c.get('gap'):   # ignored twice: the gap rests for a week, and the weekly brief hands it to the tutor
            n = self.state['n']
            if c['gap'] in cards.ignored_gaps([self.card(k) or {} for k in range(n, max(0, n - 10), -1)]):
                kb_api.park(self.store, c["gap"], now + cards.GAP_REST_DAYS * cards.DAY, "telegram")
        if self.state['pending'] == c['n']:
            self.state['pending'] = None
        self.save()


COMMANDS = [('next', 'A question now'), ('stats', 'How you are doing'), ('frequency', 'Questions a day, 1 to 10'),
            ('podcast', "Today's audio episode"), ('pause', 'Stop the questions'), ('resume', 'Start them again'), ('help', 'What I do')]


def register(tg=telegram):
    """Fill the bot's command menu. Cosmetic: a failure is logged and ignored."""
    try:
        tg.call('setMyCommands', commands=[{'command': c, 'description': d} for c, d in COMMANDS])
    except Exception:
        log.warning('Drip command menu not set', exc_info=True)


async def run(get_store):
    """Own the bot for the app's lifetime. Every failure is logged and retried; nothing else waits on it."""
    global RUNNING
    uid = config.DEV_UID if config.local_mode() else config.ACCESS_UID
    bot, delay, failures = None, 5, 0
    try:
        while True:
            try:
                if bot is None:
                    bot = await asyncio.to_thread(Bot, await asyncio.to_thread(get_store, uid))
                    await asyncio.to_thread(register)
                    RUNNING = bot
                await asyncio.to_thread(bot.step)
                delay = 5
                failures = 0
            except asyncio.CancelledError:
                raise
            except Exception as e:
                failures += 1
                if failures >= 3:
                    log.warning('Drip loop failed (%s consecutive failures); retrying in %ss', failures, delay, exc_info=True)
                    tg = getattr(bot, 'tg', telegram)
                    if hasattr(tg, 'close'):
                        await asyncio.to_thread(tg.close)
                else:
                    log.info('Drip loop transient failure (%s/3); retrying in %ss: %s', failures, delay, e)
                await asyncio.sleep(delay)
                delay = min(delay * 2, 300)
    finally:
        RUNNING = None
        tg = getattr(bot, 'tg', telegram)
        if hasattr(tg, 'close'):
            await asyncio.to_thread(tg.close)
