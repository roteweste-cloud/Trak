import type { ComponentChildren } from 'preact';
import { project, type StepId } from '../../state/project';
import { Icon } from '../Icons';

export function Panel(props: { title: string; lead: ComponentChildren; children?: ComponentChildren }) {
  return (
    <div className="panel-inner">
      <h2 className="panel-title">{props.title}</h2>
      <p className="panel-lead">{props.lead}</p>
      {props.children}
    </div>
  );
}

export function NextButton(props: { step: StepId; next: StepId; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      className="btn btn-primary btn-block next"
      disabled={props.disabled}
      onClick={() => project.step.value = props.next}
    >
      {props.label}
      <Icon name="forward" />
    </button>
  );
}

export function fmt(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '–';
  return v.toFixed(digits).replace('.', ',');
}
