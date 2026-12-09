import { useState, useRef, useEffect } from 'react';
import {
  Bot,
  CheckCircle2,
  KeyRound,
  Link2,
  RotateCcw,
  ShieldCheck,
  ShieldX,
  Skull,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import type { Identity } from '@me2em/core';
import {
  AgentFlow,
  type AgentMandate,
  type AgentProvision,
  type AgentSessionInfo,
  type AgentVerifyResult,
} from '@/lib/sandbox/agent';
import { fill, type AgentCopy } from './copy';
import {
  Card,
  KvRow,
  NegativeCard,
  OkBadge,
  ScenarioFooter,
  ScenarioHeader,
  ScopeChip,
  StageButton,
  WarnBadge,
} from './ui';

interface Props {
  identity: Identity;
  copy: AgentCopy;
}

type Stage =
  | 'idle'
  | 'provisioned'
  | 'mandated'
  | 'session'
  | 'verified'
  | 'sessionRevoked'
  | 'recheckFailed'
  | 'futureSession'
  | 'killSwitch'
  | 'mandateDead';

type Busy =
  | null
  | 'provision'
  | 'mandate'
  | 'session'
  | 'verify'
  | 'revokeSession'
  | 'recheck'
  | 'future'
  | 'killSwitch'
  | 'recheckFuture';

/** Highest breadcrumb milestone (0..5) reached at each stage. -1 = none yet. */
const MILESTONE: Record<Stage, number> = {
  idle: -1,
  provisioned: 0,
  mandated: 1,
  session: 2,
  verified: 3,
  sessionRevoked: 4,
  recheckFailed: 4,
  futureSession: 4,
  killSwitch: 5,
  mandateDead: 5,
};

function shorten(s: string, chars = 10): string {
  if (s.length <= chars * 2) return s;
  return `${s.slice(0, chars)}…${s.slice(-chars)}`;
}

function FlowBreadcrumb({ stage, copy }: { stage: Stage; copy: AgentCopy }) {
  const reached = MILESTONE[stage];
  return (
    <div className="flex flex-wrap items-center gap-1 font-mono text-xs">
      {copy.breadcrumb.map((name, i) => (
        <span
          key={name}
          className={i <= reached ? 'text-success-strong' : 'text-foreground-subtle'}
        >
          {i > 0 && <span className="mr-1 text-foreground-subtle">→</span>}
          {name}
        </span>
      ))}
    </div>
  );
}

/** Collapsible long token — collapsed by default so the panel stays readable. */
function TokenToggle({
  token,
  showLabel,
  hideLabel,
}: {
  token: string;
  showLabel: string;
  hideLabel: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        className="self-start text-xs text-foreground-muted underline underline-offset-2 transition-colors hover:text-foreground"
      >
        {show ? hideLabel : showLabel}
      </button>
      {show && (
        <code className="break-all rounded-md border border-border bg-background-tertiary p-2 font-mono text-xs text-foreground-muted">
          {token}
        </code>
      )}
    </div>
  );
}

/** One node of the root → handle → sub attestation chain. */
function ChainNode({
  label,
  jti,
  highlight,
}: {
  label: string;
  jti: string;
  highlight: 'live' | 'dead';
}) {
  return (
    <div
      className={`flex flex-col gap-0.5 rounded-lg border px-3 py-2 text-center ${
        highlight === 'dead'
          ? 'border-destructive/40 bg-destructive/5'
          : 'border-brand-500/30 bg-background'
      }`}
    >
      <span className="text-xs font-semibold text-foreground">{label}</span>
      <code className="font-mono text-xs text-foreground-muted">{shorten(jti, 8)}</code>
    </div>
  );
}

function HandleCard({ provision, copy }: { provision: AgentProvision; copy: AgentCopy }) {
  const l = copy.labels;
  return (
    <Card title={copy.provisionTitle} icon={<Bot size={14} />}>
      <KvRow label={l.hostHandle}>
        <span className="flex flex-wrap items-center gap-1.5">
          <code className="font-mono">{provision.handleName}</code>
          <OkBadge>{l.handleId}: {shorten(provision.handleId, 12)}</OkBadge>
        </span>
      </KvRow>
      <KvRow label={l.agentSubHandle}>
        <span className="flex flex-wrap items-center gap-1.5">
          <code className="font-mono">{provision.subName}</code>
          <OkBadge>{l.handleId}: {shorten(provision.subId, 12)}</OkBadge>
        </span>
      </KvRow>
    </Card>
  );
}

function MandateCard({
  mandate,
  attestationDead,
  copy,
}: {
  mandate: AgentMandate;
  attestationDead: boolean;
  copy: AgentCopy;
}) {
  const l = copy.labels;
  return (
    <Card title={copy.mandateTitle} icon={<ShieldCheck size={14} />}>
      <KvRow label={l.audiences}>
        <span className="flex flex-wrap gap-1.5">
          {mandate.audiences.map((a) => (
            <ScopeChip key={a}>{a}</ScopeChip>
          ))}
        </span>
      </KvRow>
      <KvRow label={l.scopes}>
        <span className="flex flex-wrap gap-1.5">
          {mandate.scopes.map((s) => (
            <ScopeChip key={s}>{s}</ScopeChip>
          ))}
        </span>
      </KvRow>
      <KvRow label={l.maxSessionTtl}>
        <span className="font-mono text-xs">{mandate.maxSessionTtl}s</span>
      </KvRow>
      <KvRow label={l.subNamePatterns}>
        <span className="flex flex-wrap gap-1.5">
          {mandate.subNamePatterns.map((p) => (
            <ScopeChip key={p}>{p}</ScopeChip>
          ))}
        </span>
      </KvRow>

      <div className="mt-1 flex flex-col gap-2">
        <span className="text-xs font-semibold text-foreground">{copy.chainTitle}</span>
        <div className="flex flex-wrap items-center gap-2">
          <ChainNode label={l.chainRoot} jti="root pub key" highlight={attestationDead ? 'dead' : 'live'} />
          <Link2 size={14} className="text-foreground-subtle" aria-hidden="true" />
          <ChainNode label={l.chainHandle} jti={mandate.handleAttestationJti} highlight={attestationDead ? 'dead' : 'live'} />
          <Link2 size={14} className="text-foreground-subtle" aria-hidden="true" />
          <ChainNode label={l.chainSub} jti={mandate.subAttestationJti} highlight="live" />
        </div>
      </div>

      <KvRow label={l.handleAttestationJti}>
        <code className="font-mono text-xs">{shorten(mandate.handleAttestationJti, 14)}</code>
      </KvRow>
      <KvRow label={l.subAttestationJti}>
        <code className="font-mono text-xs">{shorten(mandate.subAttestationJti, 14)}</code>
      </KvRow>
      <KvRow label={l.subAttestationTtl}>
        <span className="font-mono text-xs">{mandate.subAttestationTtlSeconds}s</span>
      </KvRow>

      <div className="flex flex-col gap-2">
        <TokenToggle
          token={mandate.handleAttestationToken}
          showLabel={l.showToken}
          hideLabel={l.hideToken}
        />
      </div>
    </Card>
  );
}

function SessionCard({
  session,
  title,
  copy,
  dead,
}: {
  session: AgentSessionInfo;
  title: string;
  copy: AgentCopy;
  dead?: boolean;
}) {
  const l = copy.labels;
  return (
    <Card
      title={title}
      icon={<KeyRound size={14} />}
    >
      <KvRow label={l.sessionJti}>
        <code className={`font-mono text-xs ${dead ? 'text-destructive' : ''}`}>
          {shorten(session.jti, 14)}
        </code>
      </KvRow>
      <KvRow label={l.sessionAudience}>
        <code className="font-mono text-xs">{session.audience}</code>
      </KvRow>
      <KvRow label={l.sessionScopes}>
        <span className="flex flex-wrap gap-1.5">
          {session.scopes.map((s) => (
            <ScopeChip key={s}>{s}</ScopeChip>
          ))}
        </span>
      </KvRow>
      <KvRow label={l.sessionTtl}>
        <span className="font-mono text-xs">{session.ttl}s</span>
      </KvRow>
      <TokenToggle token={session.token} showLabel={l.showToken} hideLabel={l.hideToken} />
    </Card>
  );
}

/** Verification outcome rendered as a labelled badge row. */
function VerifyRow({
  result,
  okText,
  failText,
  invert,
  copy,
}: {
  result: AgentVerifyResult;
  okText: string;
  failText: string;
  /** When true, `ok=false` is the *expected* success (revoked/dead) → green. */
  invert?: boolean;
  copy: AgentCopy;
}) {
  const pass = invert ? !result.ok : result.ok;
  return (
    <KvRow label={copy.labels.verification}>
      {pass ? (
        <OkBadge>
          <CheckCircle2 size={12} /> {invert ? failText : okText}
        </OkBadge>
      ) : (
        <WarnBadge>
          <XCircle size={12} /> {invert ? okText : failText}
        </WarnBadge>
      )}
    </KvRow>
  );
}

export default function ScenarioAgent({ identity, copy }: Props) {
  const [stage, setStage] = useState<Stage>('idle');
  const [busy, setBusy] = useState<Busy>(null);
  const [provision, setProvision] = useState<AgentProvision | null>(null);
  const [mandate, setMandate] = useState<AgentMandate | null>(null);
  const [session1, setSession1] = useState<AgentSessionInfo | null>(null);
  const [verifyBefore, setVerifyBefore] = useState<AgentVerifyResult | null>(null);
  const [revokedSessionJti, setRevokedSessionJti] = useState<string | null>(null);
  const [recheckAfter, setRecheckAfter] = useState<AgentVerifyResult | null>(null);
  const [futureSession, setFutureSession] = useState<AgentSessionInfo | null>(null);
  const [futureVerify, setFutureVerify] = useState<AgentVerifyResult | null>(null);
  const [revokedAttestationJti, setRevokedAttestationJti] = useState<string | null>(null);
  const [mandateDead, setMandateDead] = useState<AgentVerifyResult | null>(null);
  const flowRef = useRef<AgentFlow | null>(null);

  useEffect(() => () => flowRef.current?.dispose(), []);

  const flow = (): AgentFlow => {
    if (!flowRef.current) flowRef.current = new AgentFlow(identity);
    return flowRef.current;
  };

  const run = async <T,>(b: Busy, fn: () => Promise<T>): Promise<T> => {
    setBusy(b);
    try {
      return await fn();
    } finally {
      setBusy(null);
    }
  };

  const handleProvision = async () => {
    if (busy) return;
    const p = await run('provision', () => flow().provision());
    setProvision(p);
    setStage('provisioned');
  };

  const handleMandate = async () => {
    if (busy) return;
    const m = await run('mandate', () => flow().issueMandate());
    setMandate(m);
    setStage('mandated');
  };

  const handleSession = async () => {
    if (busy) return;
    const s = await run('session', () => flow().openSession());
    setSession1(s);
    setStage('session');
  };

  const handleVerify = async () => {
    if (busy) return;
    const v = await run('verify', () => flow().verifySession());
    setVerifyBefore(v);
    setStage('verified');
  };

  const handleRevokeSession = async () => {
    if (busy) return;
    const r = await run('revokeSession', async () => flow().revokeSession());
    setRevokedSessionJti(r.revokedJti);
    setStage('sessionRevoked');
  };

  const handleRecheck = async () => {
    if (busy) return;
    const v = await run('recheck', () => flow().recheckSession());
    setRecheckAfter(v);
    setStage('recheckFailed');
  };

  const handleFutureSession = async () => {
    if (busy) return;
    const { session, verify } = await run('future', () => flow().openFutureSession());
    setFutureSession(session);
    setFutureVerify(verify);
    setStage('futureSession');
  };

  const handleKillSwitch = async () => {
    if (busy) return;
    const r = await run('killSwitch', async () => flow().revokeAttestation());
    setRevokedAttestationJti(r.revokedJti);
    setStage('killSwitch');
  };

  const handleRecheckFuture = async () => {
    if (busy) return;
    const v = await run('recheckFuture', () => flow().recheckFutureSession());
    setMandateDead(v);
    setStage('mandateDead');
  };

  const handleRestart = () => {
    flowRef.current?.dispose();
    flowRef.current = null;
    setStage('idle');
    setBusy(null);
    setProvision(null);
    setMandate(null);
    setSession1(null);
    setVerifyBefore(null);
    setRevokedSessionJti(null);
    setRecheckAfter(null);
    setFutureSession(null);
    setFutureVerify(null);
    setRevokedAttestationJti(null);
    setMandateDead(null);
  };

  const attestationDead = revokedAttestationJti !== null;

  // CTA per stage.
  const cta: Record<
    Stage,
    { onClick: () => void; busy: Busy; icon: LucideIcon; label: string } | null
  > = {
    idle: { onClick: handleProvision, busy: 'provision', icon: Bot, label: copy.ctaProvision },
    provisioned: { onClick: handleMandate, busy: 'mandate', icon: ShieldCheck, label: copy.ctaMandate },
    mandated: { onClick: handleSession, busy: 'session', icon: KeyRound, label: copy.ctaSession },
    session: { onClick: handleVerify, busy: 'verify', icon: ShieldCheck, label: copy.ctaVerify },
    verified: { onClick: handleRevokeSession, busy: 'revokeSession', icon: ShieldX, label: copy.ctaRevokeSession },
    sessionRevoked: { onClick: handleRecheck, busy: 'recheck', icon: ShieldCheck, label: copy.ctaRecheck },
    recheckFailed: { onClick: handleFutureSession, busy: 'future', icon: Bot, label: copy.ctaFutureSession },
    futureSession: { onClick: handleKillSwitch, busy: 'killSwitch', icon: Skull, label: copy.ctaKillSwitch },
    killSwitch: { onClick: handleRecheckFuture, busy: 'recheckFuture', icon: ShieldCheck, label: copy.ctaRecheckFuture },
    mandateDead: { onClick: handleRestart, busy: null, icon: RotateCcw, label: copy.ctaRestart },
  };
  const activeCta = cta[stage];

  return (
    <div className="flex flex-col gap-5">
      <ScenarioHeader
        icon={<Bot size={20} />}
        title={copy.title}
        description={copy.description}
      />

      <FlowBreadcrumb stage={stage} copy={copy} />

      {provision && (
        <div className="flex flex-col gap-2">
          <HandleCard provision={provision} copy={copy} />
          <p className="text-xs text-foreground-muted text-balance">{copy.provisionNote}</p>
        </div>
      )}

      {mandate && (
        <div className="flex flex-col gap-2">
          <MandateCard mandate={mandate} attestationDead={attestationDead} copy={copy} />
          <p className="text-xs text-foreground-muted text-balance">{copy.mandateNote}</p>
        </div>
      )}

      {session1 && (
        <div className="flex flex-col gap-2">
          <SessionCard
            session={session1}
            title={copy.sessionTitle}
            copy={copy}
            dead={revokedSessionJti !== null}
          />
          <p className="text-xs text-foreground-muted text-balance">{copy.sessionNote}</p>
        </div>
      )}

      {verifyBefore && (
        <Card title={copy.sessionTitle} icon={<ShieldCheck size={14} />}>
          <VerifyRow
            result={verifyBefore}
            okText={copy.verifyOk}
            failText={copy.recheckFail}
            copy={copy}
          />
        </Card>
      )}

      {revokedSessionJti && (
        <NegativeCard text={fill(copy.revokeSessionNote, { jti: shorten(revokedSessionJti, 8) })} />
      )}

      {recheckAfter && (
        <Card title={copy.sessionTitle} icon={<ShieldX size={14} />}>
          <VerifyRow
            result={recheckAfter}
            okText={copy.verifyOk}
            failText={copy.recheckFail}
            invert
            copy={copy}
          />
        </Card>
      )}

      {futureSession && (
        <>
          <SessionCard
            session={futureSession}
            title={copy.futureSessionTitle}
            copy={copy}
            dead={mandateDead !== null}
          />
          {futureVerify && (
            <NegativeCard text={copy.futureSessionWarn} />
          )}
        </>
      )}

      {revokedAttestationJti && (
        <NegativeCard text={fill(copy.killSwitchNote, { jti: shorten(revokedAttestationJti, 8) })} />
      )}

      {mandateDead && (
        <Card title={copy.futureSessionTitle} icon={<Skull size={14} />}>
          <VerifyRow
            result={mandateDead}
            okText={copy.verifyOk}
            failText={copy.mandateDeadOk}
            invert
            copy={copy}
          />
        </Card>
      )}

      {activeCta && (
        <StageButton
          onClick={activeCta.onClick}
          busy={busy !== null && busy === activeCta.busy}
          disabled={busy !== null}
          icon={<activeCta.icon size={16} />}
          label={activeCta.label}
        />
      )}

      {provision && (
        <ScenarioFooter icon={<ShieldCheck size={14} />}>
          {copy.footerRoot}{' '}
          <code className="font-mono">{shorten(flowRef.current!.rootPubKeyHex, 16)}</code>
        </ScenarioFooter>
      )}
    </div>
  );
}
