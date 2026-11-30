import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ReviewPanel } from './Review';
import type { Attempt } from './types';

const attempt: Attempt = {
  id: 'a', mode: 'reading', category: 'repair', status: 'submitted', started_at: 1, explanation: 'Root cause', hints_used: 0,
  revision: 1, refs: [], hints: [],
  result: { score: 90, process: 80, process_note: 'A trace', by: 'examiner', summary: 'Fixed `>=`.',
    findings: [{ id: 'f1', met: true, note: 'Correct.' }], misconceptions: [], strengths: ['Used evidence.'], improve: [],
    takeaways: [{ principle: 'State the invariant', evidence: 'Traced the limit.', next_time: 'Check below, at and above.' }] },
  review: { expected_behaviour: 'Keep capacity.', execution_path: '1. Add\n2. Trim', root_cause: 'Comparison.', interactions: '',
    model_answer: 'A reference answer.', fix_summary: '', findings: [{ id: 'f1', text: 'The comparison.', key: true, locations: [{ path: 'Store.java', start: 2, end: 2 }] }] },
};

describe('coding review', () => {
  it('leads with takeaways, collapses evidence, and preserves source navigation', () => {
    const onOpen = vi.fn();
    const { container } = render(<ReviewPanel attempt={attempt} category="repair" onAttempt={vi.fn()} onNext={vi.fn()} onOpen={onOpen} />);
    expect(screen.getByRole('heading', { name: 'Take into your next exercise' })).toBeVisible();
    expect(container.querySelector('code')?.textContent).toBe('>=');
    const summary = screen.getByText(/Marking breakdown/);
    expect(summary.closest('details')?.open).toBe(false);
    fireEvent.click(summary);
    fireEvent.click(screen.getByRole('button', { name: 'Store.java:2' }));
    expect(onOpen).toHaveBeenCalledWith('Store.java', 2, 2);
  });
  it('keeps older feedback readable without inventing takeaways', () => {
    const old = { ...attempt, result: { ...attempt.result!, takeaways: undefined, improve: ['Trace the caller.'] } };
    render(<ReviewPanel attempt={old} category="repair" onAttempt={vi.fn()} onNext={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.queryByRole('heading', { name: 'Take into your next exercise' })).toBeNull();
    fireEvent.click(screen.getByText('Feedback details'));
    expect(screen.getByText('Trace the caller.')).toBeVisible();
  });
  it('escapes feedback HTML while formatting inline code', () => {
    const unsafe = { ...attempt, result: { ...attempt.result!, summary: '<img src=x onerror=alert(1)> `safe`' } };
    const { container } = render(<ReviewPanel attempt={unsafe} category="repair" onAttempt={vi.fn()} onNext={vi.fn()} onOpen={vi.fn()} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('code')?.textContent).toBe('safe');
  });
  it('shows partial verdicts in the breakdown and reads older met-only findings', () => {
    const rev = { ...attempt.review!, findings: [...attempt.review!.findings, { id: 'f2', text: 'The caller.', key: false, locations: [] }, { id: 'f3', text: 'The test.', key: false, locations: [] }] };
    const findings = [{ id: 'f1', met: true, note: '' }, { id: 'f2', met: false, verdict: 'partial' as const, note: 'Half the trace.' }, { id: 'f3', met: false, note: '' }];
    const { container } = render(<ReviewPanel attempt={{ ...attempt, review: rev, result: { ...attempt.result!, findings } }} category="repair" onAttempt={vi.fn()} onNext={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.getByText('Marking breakdown · 1/3 covered, 1 partly')).toBeInTheDocument();
    expect([...container.querySelectorAll('.cw-findings li')].map((li) => li.className)).toEqual(['is-met', 'is-partial', 'is-missed']);
    expect(screen.getByText('Partly')).toBeInTheDocument();
  });
  it('counts wrong answers, compares the exact output, shows the working habits and the time against the target', () => {
    const rev = { ...attempt.review!, minutes: 20, predict: { entry: 'demo.py', expected: 'a=1\nb=2' },
      findings: [{ ...attempt.review!.findings[0], central: true }] };
    const result = { ...attempt.result!, findings: [{ id: 'f1', met: false, verdict: 'contradicted' as const, note: 'Said the reverse.' }, { id: 'output', met: false, verdict: 'partial' as const, note: '1 of 2 lines match what the program prints.' }],
      process_marks: { route: { verdict: 'met' as const, note: 'In order.' }, evidence: { verdict: 'partial' as const, note: 'Named one function.' }, check: { verdict: 'missed' as const, note: 'Never checked.' } } };
    const { container } = render(<ReviewPanel attempt={{ ...attempt, elapsed_sec: 1800, predicted: 'a=1\nb=3', review: rev, result }} category="comprehension" onAttempt={vi.fn()} onNext={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.getByText('Marking breakdown · 0/1 covered, 1 wrong')).toBeInTheDocument();
    expect(screen.getByText('Central')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Exact output' })).toHaveTextContent('1 of 2 lines match');
    expect(container.querySelectorAll('.cw-output .is-wrong')).toHaveLength(1);
    expect(screen.getByText('min · target 20').closest('.cw-score')).toHaveClass('is-over');
    fireEvent.click(screen.getByText('Feedback details'));
    expect(screen.getByText('Checked the conclusion.')).toBeVisible();
  });
  it('opens self-marking', () => {
    const { container } = render(<ReviewPanel attempt={{ ...attempt, result: null }} category="repair" onAttempt={vi.fn()} onNext={vi.fn()} onOpen={vi.fn()} />);
    expect(container.querySelector('details[open]')).not.toBeNull();
    expect(screen.getByRole('checkbox')).toBeVisible();
  });
});
