"use client";
import { useCallback, useEffect, useState } from "react";
import { FLOWS } from "./data/flows";
import { Diagram } from "./Diagram";
import { Drawer } from "./Architecture";

export function FlowsView() {
  const [flowId, setFlowId] = useState(FLOWS[0].id);
  const [step, setStep] = useState(0);
  const [detail, setDetail] = useState<string | null>(null);
  const flow = FLOWS.find((f) => f.id === flowId)!;
  const s = flow.steps[step];
  const last = step === flow.steps.length - 1;
  const close = useCallback(() => setDetail(null), []);
  const pick = (id: string) => { setFlowId(id); setStep(0); };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (detail || (e.target as HTMLElement)?.closest?.("input, textarea, select")) return;
      if (e.key === "ArrowRight") setStep((n) => Math.min(n + 1, flow.steps.length - 1));
      if (e.key === "ArrowLeft") setStep((n) => Math.max(n - 1, 0));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [flow, detail]);

  return (
    <div className="fz-flows">
      <p className="fz-intro">Walk the system through what an interviewer will ask about: a cold start, a single fill, and each way it can fail. Each step lights the parts involved; red is what is failing. Use the arrow keys to step, and select a box for its details.</p>
      <div className="fz-flow-picker" role="tablist" aria-label="Scenarios">
        {FLOWS.map((f) => (
          <button key={f.id} type="button" role="tab" aria-selected={f.id === flowId} className={`fz-flow-tab${f.id === flowId ? " is-active" : ""}`} onClick={() => pick(f.id)}>{f.title}</button>
        ))}
      </div>
      <div className="fz-card fz-flow-card">
        <div className="fz-flow-head">
          <div>
            <div className="fz-kicker">{flow.title}</div>
            <h3>{flow.question}</h3>
          </div>
          <div className="fz-stepper" aria-label="Steps">
            {flow.steps.map((x, i) => (
              <button key={x.title} type="button" className={`fz-step-dot${i === step ? " is-active" : ""}${i < step ? " is-done" : ""}`} aria-label={`Step ${i + 1}: ${x.title}`} aria-current={i === step ? "step" : undefined} onClick={() => setStep(i)} />
            ))}
          </div>
        </div>
        <div className="fz-flow-step" aria-live="polite">
          <div className="fz-step-n">{step + 1}<span>/{flow.steps.length}</span></div>
          <div>
            <h4>{s.title}</h4>
            <p>{s.text}</p>
            {last && <p className="fz-takeaway"><strong>Takeaway.</strong> {flow.takeaway}</p>}
          </div>
          <div className="fz-step-actions">
            <button type="button" className="button" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</button>
            {last ? (
              <button type="button" className="button is-primary" onClick={() => { const i = FLOWS.findIndex((f) => f.id === flowId); pick(FLOWS[(i + 1) % FLOWS.length].id); }}>Next scenario</button>
            ) : (
              <button type="button" className="button is-primary" onClick={() => setStep(step + 1)}>Next</button>
            )}
          </div>
        </div>
        <Diagram lit={s.nodes} litEdges={s.edges} down={s.down} onSelect={setDetail} selected={detail} label={`${flow.title}, step ${step + 1}`} />
      </div>
      <Drawer id={detail} onClose={close} />
    </div>
  );
}
