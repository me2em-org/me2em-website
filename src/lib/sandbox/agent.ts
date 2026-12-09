import {
  Identity,
  Session,
  type Handle,
  type SubHandle,
} from '@me2em/core';
import { logger } from './logger';

/**
 * Interactive UC-1 agent flow, broken into user-triggered phases. The previous
 * one-shot `runAgentScenario` ran every step at once and returned a flat
 * result; this stateful runner holds the live Handle / SubHandle / attestation
 * / session artifacts between phases so the UI can step the reader through
 * mandate issuance, session verification, the contrast between revoking a
 * single session and revoking the attestation itself, and the one-call kill
 * switch — exactly the UC-1 attestation-revocation story.
 *
 * Every method logs through the shared `logger` (tagged `agent`) so the Crypto
 * Operation Log mirrors what the protocol actually did at each click.
 */

/** The mandate the owner issued, plus the two attestation artifacts it produced. */
export interface AgentMandate {
  /** Inputs the owner chose — shown so the reader sees what the mandate binds. */
  audiences: string[];
  scopes: string[];
  maxSessionTtl: number;
  subNamePatterns: string[];
  /** Root → Handle attestation (A). */
  handleAttestationToken: string;
  handleAttestationJti: string;
  /** Handle → SubHandle attestation (B). */
  subAttestationToken: string;
  subAttestationJti: string;
  subAttestationTtlSeconds: number;
}

/** A session the agent signed with its own key. */
export interface AgentSessionInfo {
  token: string;
  /** The session JTI (`sessionId`) verifiers check against the revocation store. */
  jti: string;
  audience: string;
  scopes: string[];
  ttl: number;
}

/** Outcome of one `Session.verifyAttested` call. */
export interface AgentVerifyResult {
  ok: boolean;
  /** Short reason snippet from the thrown error when verification failed. */
  reason: string;
}

/** Provisioning result: the agent's host Handle and its SubHandle. */
export interface AgentProvision {
  handleName: string;
  handleId: string;
  subName: string;
  subId: string;
}

export class AgentFlow {
  private identity: Identity;
  private agentHandle: Handle | null = null;
  private agentSub: SubHandle | null = null;
  private mandate: AgentMandate | null = null;
  private session1: AgentSessionInfo | null = null;
  private session2: AgentSessionInfo | null = null;
  private revokedIds = new Set<string>();

  // Mandate parameters — fixed for this scenario. The values mirror the
  // travel-planner agent scoped to a booking API from the protocol's UC-1
  // narrative; they are runtime data shown to the reader, not copy.
  private readonly handleName = 'agent-host';
  private readonly subName = 'travel-planner';
  private readonly audience = 'booking.api.example';
  private readonly handleScopes = ['travel:search', 'travel:book'];
  private readonly subScopes = ['travel:search'];
  private readonly maxSessionTtl = 3600;
  private readonly subNamePatterns = ['*'];
  private readonly sessionTtl = 3600;
  private readonly subAttestationTtlSeconds = 86400;

  constructor(identity: Identity) {
    this.identity = identity;
    logger.setScenario('agent');
  }

  /** Hex of the root Identity's public key — the single key every verifier needs. */
  get rootPubKeyHex(): string {
    return Array.from(this.identity.getPublicKey())
      .map((b: number) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  /** The attestation chain presented to verifiers, in order: root → handle → sub. */
  private chainTokens(): string[] {
    return this.mandate
      ? [this.mandate.handleAttestationToken, this.mandate.subAttestationToken]
      : [];
  }

  /** JTIs every verifier must check (the mandate's, not only the session id). */
  private chainJtis(): string[] {
    return this.mandate
      ? [this.mandate.handleAttestationJti, this.mandate.subAttestationJti]
      : [];
  }

  /** Phase 1 — derive the agent's host Handle and the agent SubHandle under it. */
  async provision(): Promise<AgentProvision> {
    logger.info(`Deriving agent Handle "${this.handleName}"…`);
    this.agentHandle = await this.identity.deriveHandle(this.handleName, {
      displayName: 'Agent Host',
    });

    logger.info(`Deriving agent SubHandle "${this.subName}"…`);
    this.agentSub = await this.agentHandle.deriveSubHandle(this.subName, {
      displayName: 'Travel Planner Agent',
    });

    logger.success('Agent identity provisioned', `${this.handleName}/${this.subName}`);
    return {
      handleName: this.handleName,
      handleId: this.agentHandle.getId(),
      subName: this.subName,
      subId: this.agentSub.getId(),
    };
  }

  /** Phase 2 — owner attests the Handle (root → handle mandate), then the Handle
   *  attests the SubHandle (handle → sub). Both artifacts become the chain. */
  async issueMandate(): Promise<AgentMandate> {
    if (!this.agentHandle) throw new Error('Agent not provisioned');

    logger.info('Owner issues root attestation for the agent Handle…');
    const A = await this.identity.attestHandle(this.handleName, {
      audiences: [this.audience],
      scopes: this.handleScopes,
      maxSessionTtl: this.maxSessionTtl,
      subNamePatterns: this.subNamePatterns,
    });
    logger.success('Root attestation issued', `jti ${A.jti.slice(0, 8)}`);

    logger.info('Agent Handle issues SubHandle attestation…');
    const B = await this.agentHandle.attestSubHandle(
      this.subName,
      { audiences: [this.audience], scopes: this.subScopes, maxSessionTtl: this.maxSessionTtl },
      { ttlSeconds: this.subAttestationTtlSeconds },
    );
    logger.success('SubHandle attestation issued', `jti ${B.jti.slice(0, 8)}`);

    this.mandate = {
      audiences: [this.audience],
      scopes: this.handleScopes,
      maxSessionTtl: this.maxSessionTtl,
      subNamePatterns: this.subNamePatterns,
      handleAttestationToken: A.token,
      handleAttestationJti: A.jti,
      subAttestationToken: B.token,
      subAttestationJti: B.jti,
      subAttestationTtlSeconds: this.subAttestationTtlSeconds,
    };
    return this.mandate;
  }

  /** Phase 3 — the agent signs its own session against the booking API. */
  async openSession(): Promise<AgentSessionInfo> {
    if (!this.agentSub) throw new Error('Agent not provisioned');
    logger.info('Agent creates a session', `audience ${this.audience}`);
    const s = await Session.create(this.agentSub, {
      audience: this.audience,
      scopes: this.subScopes,
      ttl: this.sessionTtl,
    });
    this.session1 = {
      token: s.token,
      jti: s.sessionId,
      audience: this.audience,
      scopes: this.subScopes,
      ttl: this.sessionTtl,
    };
    logger.success('Session signed by the agent', `jti ${s.sessionId.slice(0, 8)}`);
    return this.session1;
  }

  /** Phase 4 — a verifier checks the session + chain. Before any revocation: pass. */
  async verifySession(): Promise<AgentVerifyResult> {
    if (!this.session1) throw new Error('No session to verify');
    logger.info('Verifier checks the session (before revocation)…');
    try {
      await Session.verifyAttested(
        this.session1.token,
        this.identity.getPublicKey(),
        this.chainTokens(),
        this.audience,
      );
      logger.success('Session verified — agent authorized');
      return { ok: true, reason: '' };
    } catch (e: unknown) {
      const reason = (e instanceof Error ? e.message : String(e)).slice(0, 80);
      logger.error('Verification failed unexpectedly', reason);
      return { ok: false, reason };
    }
  }

  /** Phase 5 — owner revokes the single session JTI. Kills one request only. */
  revokeSession(): { revokedJti: string } {
    if (!this.session1) throw new Error('No session to revoke');
    logger.info('Owner revokes the session…', this.session1.jti.slice(0, 8));
    this.revokedIds.add(this.session1.jti);
    logger.warn('Session JTI added to the revocation store', this.session1.jti.slice(0, 8));
    return { revokedJti: this.session1.jti };
  }

  /** Phase 6 — re-check the same session. Now REVOKED. */
  async recheckSession(): Promise<AgentVerifyResult> {
    if (!this.session1) throw new Error('No session to recheck');
    logger.info('Verifier re-checks the revoked session…');
    const checker = { isRevoked: async (sid: string) => this.revokedIds.has(sid) };
    try {
      await Session.verifyAttested(
        this.session1.token,
        this.identity.getPublicKey(),
        this.chainTokens(),
        this.audience,
        checker,
      );
      logger.error('Expected REVOKED, but verification passed');
      return { ok: true, reason: '' };
    } catch (e: unknown) {
      const reason = (e instanceof Error ? e.message : String(e)).slice(0, 80);
      logger.warn('Session REVOKED — verification fails', reason);
      return { ok: false, reason };
    }
  }

  /** Phase 7 — the agent simply opens a new session (new JTI). Verifies fine:
   *  session revocation killed one request, the mandate itself is still alive. */
  async openFutureSession(): Promise<{ session: AgentSessionInfo; verify: AgentVerifyResult }> {
    if (!this.agentSub) throw new Error('Agent not provisioned');
    logger.info('Agent opens a brand-new session (new JTI, mandate still valid)…');
    const s = await Session.create(this.agentSub, {
      audience: this.audience,
      scopes: this.subScopes,
      ttl: this.sessionTtl,
    });
    this.session2 = {
      token: s.token,
      jti: s.sessionId,
      audience: this.audience,
      scopes: this.subScopes,
      ttl: this.sessionTtl,
    };

    const checker = { isRevoked: async (sid: string) => this.revokedIds.has(sid) };
    let verify: AgentVerifyResult;
    try {
      await Session.verifyAttested(
        s.token,
        this.identity.getPublicKey(),
        this.chainTokens(),
        this.audience,
        checker,
      );
      verify = { ok: true, reason: '' };
      logger.warn('New session VERIFIED — revoking sessions one by one cannot stop the agent');
    } catch (e: unknown) {
      const reason = (e instanceof Error ? e.message : String(e)).slice(0, 80);
      verify = { ok: false, reason };
      logger.error('New session failed unexpectedly', reason);
    }
    return { session: this.session2, verify };
  }

  /** Phase 8 — the kill switch: revokeAttestation(A.jti). The mandate's JTI enters
   *  the same store; verifiers that check every JTI in the chain stop trusting
   *  the agent instantly, future sessions included. */
  revokeAttestation(): { revokedJti: string } {
    if (!this.mandate) throw new Error('No mandate to revoke');
    const jti = this.mandate.handleAttestationJti;
    logger.info('Owner pulls the kill switch — revokeAttestation(A.jti)…', jti.slice(0, 8));
    this.revokedIds.add(jti);
    logger.warn('Mandate JTI added to the revocation store', jti.slice(0, 8));
    return { revokedJti: jti };
  }

  /** Phase 9 — re-check the future session with a chain-aware checker. The
   *  checker tests the session id AND every JTI in the presented chain, so the
   *  revoked mandate JTI now fails the whole session: MANDATE DEAD. */
  async recheckFutureSession(): Promise<AgentVerifyResult> {
    if (!this.session2) throw new Error('No future session to recheck');
    logger.info('Verifier re-checks the future session (chain-aware)…');
    const jtis = this.chainJtis();
    const checker = {
      isRevoked: async (sid: string) =>
        this.revokedIds.has(sid) || jtis.some((j) => this.revokedIds.has(j)),
    };
    try {
      await Session.verifyAttested(
        this.session2.token,
        this.identity.getPublicKey(),
        this.chainTokens(),
        this.audience,
        checker,
      );
      logger.error('Expected the mandate to be dead, but verification passed');
      return { ok: true, reason: '' };
    } catch (e: unknown) {
      const reason = (e instanceof Error ? e.message : String(e)).slice(0, 80);
      logger.warn('MANDATE DEAD — future sessions fail too', reason);
      return { ok: false, reason };
    }
  }

  /** Reset every artifact so the reader can run the flow again from the top. */
  dispose(): void {
    this.agentHandle = null;
    this.agentSub = null;
    this.mandate = null;
    this.session1 = null;
    this.session2 = null;
    this.revokedIds.clear();
  }
}
