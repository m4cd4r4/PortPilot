import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import type { Run } from '../host';
import { laneOf } from '../lane';
import { Icon, type IconName } from './icons';

export type LampState = 'up' | 'fix' | 'bad' | 'off';
const LAMP_WORD: Record<LampState, string> = { up: 'Running', fix: 'Running, restarted by PortPilot', bad: 'Crashed', off: 'Stopped' };

/** State by shape as well as colour: filled = running, ring = stopped, diamond = crashed. `quiet` when a word beside it says the same. */
export function Lamp({ state, label, quiet }: { state: LampState; label?: string; quiet?: boolean }) {
  const word = label ?? LAMP_WORD[state];
  return quiet
    ? <span className={`lamp ${state}`} aria-hidden="true" />
    : <span className={`lamp ${state}`} role="img" aria-label={word} title={word} />;
}

/** A lamp whose state is also a hidden word, for a row or tile that is read as one line. */
export function LampWord({ state, word }: { state: LampState; word: string }) {
  return <><span className={`lamp ${state}`} aria-hidden="true" title={word.charAt(0).toUpperCase() + word.slice(1)} /><span className="sr">{word} </span></>;
}

/** A page's title with its main button at the far end. */
export function PageHead({ title, children }: { title: string; children?: ReactNode }) {
  return <header className="ptitle"><h1>{title}</h1>{children && <div className="ptitle-acts">{children}</div>}</header>;
}

/** The filter field of a list page. `hint` says what it looks through, where the label alone does not. */
export function FilterField({ label, hint, value, onChange }: { label: string; hint?: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flt">
      <Icon name="search" size={15} />
      <input className="filter" type="search" placeholder={hint ?? label} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** An app's last 24 hours, left to right: one block per run, the live one brighter, a red tick at a crash. */
export function Lane({ runs, live }: { runs?: Run[]; live: boolean }) {
  const l = laneOf(runs, live);
  return (
    <div className="lane" role="img" aria-label={l.label} title={l.label}>
      {l.blocks.map((b, i) => (
        <i key={i} className={b.now ? 'now' : undefined} style={b.now ? { right: 0, width: `${b.width}%` } : { left: `min(${b.left}%, 100% - 4px)`, width: `${b.width}%` }} />
      ))}
      {/* A crash minutes ago stays left of the block of an app running again; otherwise it is the last thing on the lane. */}
      {l.crashes.map((x, i) => <i key={`x${i}`} className="x" style={{ left: `clamp(2px, ${x}%, 100% - ${live ? 8 : 2}px)` }} />)}
    </div>
  );
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: IconName;
  /** pri: the one main action; q: a quieter one beside it. */
  kind?: 'pri' | 'q';
};

/** A labelled button with an icon. */
export function Btn({ icon, kind, className, children, ...rest }: BtnProps) {
  return (
    <button type="button" {...rest} className={['btn', kind, className].filter(Boolean).join(' ')}>
      {icon && <Icon name={icon} />}<span>{children}</span>
    </button>
  );
}

export interface Count { id: string; n: number; label: string; icon?: IconName; color?: string; on?: boolean; expanded?: boolean; onClick: () => void }

/** One slim row of counts. On Home each opens its page; on Apps and Browsers they filter the list (`filter`). */
export function Counts({ items, filter, loaded = true }: { items: Count[]; filter?: boolean; loaded?: boolean }) {
  return (
    <div className={`counts${filter ? '' : ' wide'}`} role="group" aria-label={filter ? 'Show' : 'Counts'}>
      {items.map((c) => (
        <button key={c.id} type="button" data-count={c.id} className={`${c.on ? 'on' : ''}${loaded && !c.n ? ' zero' : ''}`.trim()}
          aria-pressed={filter ? !!c.on : undefined} aria-expanded={c.expanded} onClick={c.onClick}
          style={c.color ? ({ '--c': `var(--${c.color})` } as CSSProperties) : undefined}>
          {c.icon && <Icon name={c.icon} size={16} />}{loaded && <b>{c.n}</b>} {c.label}
        </button>
      ))}
    </div>
  );
}
