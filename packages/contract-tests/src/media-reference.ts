// Reference model of the media storage protocol in docs/MEDIA_STORAGE.md (card v0.2-2).
// It models the PostgreSQL rows, the media volume and the five kinds of actors as data, with every
// database transaction and every file-system operation an atomic step, so that a test can explore
// ALL interleavings (and crashes) of a scenario. It is independent of any server code: it states
// what the protocol must guarantee, and mutants of the protocol show that the checks can fail.

export type RowState = 'pending' | 'live' | 'withdrawn' | 'retiring';

/** The legal state transitions (docs/MEDIA_STORAGE.md §4.1); a deleted row is the terminal state. */
export const TRANSITIONS: readonly (readonly [RowState | 'none', RowState | 'deleted'])[] = [
  ['none', 'pending'],
  ['pending', 'live'],
  ['pending', 'retiring'],
  ['live', 'withdrawn'],
  ['live', 'retiring'],
  ['withdrawn', 'retiring'],
  ['retiring', 'deleted'],
];

export interface Timings {
  pendingTtl: number;
  sweepMargin: number;
  claimLease: number;
  grace: number;
}

export interface Row {
  id: number;
  state: RowState;
  hash: string | null;
  expiresAt: number;
  /** Set while no retained revision references the media; the single guard of the GC claim. */
  unrefSince: number | null;
  withdrawnAt: number | null;
  claimToken: number | null;
  claimExpiresAt: number | null;
}

export interface World {
  now: number;
  nextId: number;
  nextToken: number;
  rows: Row[];
  files: string[];
  /** One entry per (media id, retained revision) reference. */
  refs: number[];
  issued: number[];
  violations: string[];
}

export type Variant =
  | 'spec'
  /** Mutant: hash-addressed single file shared by all same-hash records, cleanup unlinks by hash. */
  | 'hash-addressed'
  /** Mutant: publication does not check the pending expiry. */
  | 'publish-ignores-expiry'
  /** Mutant: adoption trusts the lookup and does not condition on the copy still being live. */
  | 'adopt-unchecked'
  /** Mutant: reference writers do not touch the media row; the claim relies on a stale unreferenced mark. */
  | 'ref-no-touch';

export type ActorKind = 'uploader' | 'referencer' | 'purger' | 'gc' | 'recovery' | 'clock';

export interface Actor {
  name: string;
  kind: ActorKind;
  pc: number;
  dead: boolean;
  crashable: boolean;
  /** uploader: content hash; referencer/purger: target media id. */
  hash: string;
  target: number;
  /** clock: absolute-or-relative advances (seconds), consumed in order. */
  jumps: number[];
  /** Working variables. */
  id: number;
  token: number;
  candidate: number;
  result: string;
}

export function newActor(
  name: string,
  kind: ActorKind,
  options: Partial<Pick<Actor, 'hash' | 'target' | 'jumps' | 'crashable'>> = {},
): Actor {
  return {
    name,
    kind,
    pc: 0,
    dead: false,
    crashable: options.crashable ?? false,
    hash: options.hash ?? '',
    target: options.target ?? 0,
    jumps: options.jumps ?? [],
    id: 0,
    token: 0,
    candidate: 0,
    result: '',
  };
}

const DONE = -1;

export function newWorld(now = 1_000_000): World {
  return {
    now,
    nextId: 1,
    nextToken: 1,
    rows: [],
    files: [],
    refs: [],
    issued: [],
    violations: [],
  };
}

export function clone<T>(value: T): T {
  return structuredClone(value);
}

function rowOf(world: World, id: number): Row | undefined {
  return world.rows.find((row) => row.id === id);
}

function incomingPath(id: number): string {
  return `incoming/${String(id)}`;
}

/** The only place that derives an object path; it never comes from client input. */
function objectPath(variant: Variant, hash: string, id: number): string {
  return variant === 'hash-addressed' ? `objects/${hash}` : `objects/${hash}-${String(id)}`;
}

function addFile(world: World, path: string): void {
  if (!world.files.includes(path)) world.files.push(path);
}

function removeFile(world: World, path: string): void {
  world.files = world.files.filter((file) => file !== path);
}

function violation(world: World, text: string): void {
  if (!world.violations.includes(text)) world.violations.push(text);
}

/** Seed a published copy (and its file) that has been unreferenced for `unreferencedFor` seconds. */
export function seedLive(
  world: World,
  hash: string,
  options: { unreferencedFor?: number; references?: number; variant?: Variant } = {},
): number {
  const id = world.nextId++;
  world.issued.push(id);
  const references = options.references ?? 0;
  const referenced = references > 0;
  world.rows.push({
    id,
    state: 'live',
    hash,
    expiresAt: 0,
    unrefSince: referenced ? null : world.now - (options.unreferencedFor ?? 0),
    withdrawnAt: null,
    claimToken: null,
    claimExpiresAt: null,
  });
  addFile(world, objectPath(options.variant ?? 'spec', hash, id));
  for (let count = 0; count < references; count += 1) world.refs.push(id);
  return id;
}

// ------------------------------------------------------------------- shared cleanup of a claimed row

/** Steps 1..3 of a claimed row: unlink the incoming file, unlink the object, delete the row. */
function cleanupStep(world: World, actor: Actor, variant: Variant, firstPc: number): void {
  const row = rowOf(world, actor.id);
  switch (actor.pc - firstPc) {
    case 0: {
      // Only the claimed id's own files are touched.
      if (row !== undefined && row.state !== 'retiring')
        violation(world, `unlink of ${String(actor.id)} in state ${row.state}`);
      removeFile(world, incomingPath(actor.id));
      actor.pc += 1;
      return;
    }
    case 1: {
      if (row !== undefined && row.state !== 'retiring')
        violation(world, `unlink of ${String(actor.id)} in state ${row.state}`);
      if (row?.hash != null) removeFile(world, objectPath(variant, row.hash, row.id));
      actor.pc += 1;
      return;
    }
    default: {
      // The row cannot be deleted while a reference exists (foreign key RESTRICT).
      if (
        row?.state === 'retiring' &&
        row.claimToken === actor.token &&
        !world.refs.includes(row.id)
      ) {
        world.rows = world.rows.filter((candidate) => candidate.id !== row.id);
      }
      actor.pc = DONE;
    }
  }
}

function claim(world: World, row: Row, actor: Actor, timings: Timings): void {
  row.state = 'retiring';
  row.claimToken = world.nextToken++;
  row.claimExpiresAt = world.now + timings.claimLease;
  row.unrefSince = null;
  actor.id = row.id;
  actor.token = row.claimToken;
}

// ------------------------------------------------------------------------------------ actors

function stepUploader(world: World, actor: Actor, variant: Variant, timings: Timings): void {
  const self = rowOf(world, actor.id);
  switch (actor.pc) {
    case 0: {
      // Reserve: a fresh, never-reused id; the pending row is committed before any byte is written.
      actor.id = world.nextId++;
      world.issued.push(actor.id);
      world.rows.push({
        id: actor.id,
        state: 'pending',
        hash: null,
        expiresAt: world.now + timings.pendingTtl,
        unrefSince: null,
        withdrawnAt: null,
        claimToken: null,
        claimExpiresAt: null,
      });
      actor.pc = 1;
      return;
    }
    case 1: {
      addFile(world, incomingPath(actor.id));
      actor.pc = 2;
      return;
    }
    case 2: {
      // Record the processed hash while the row is still pending and unexpired.
      if (self?.state === 'pending' && world.now < self.expiresAt) {
        self.hash = actor.hash;
        actor.pc = 3;
      } else {
        actor.result = 'upload_expired';
        actor.pc = 12;
      }
      return;
    }
    case 3: {
      // Atomic rename into the object path (own id in the name). The uploader may have been paused
      // past its expiry: the row can be gone by now, which leaves a rowless file for the file sweep.
      addFile(world, objectPath(variant, actor.hash, actor.id));
      removeFile(world, incomingPath(actor.id));
      actor.pc = 4;
      return;
    }
    case 4: {
      // Look up a live copy with the same hash (read only).
      const existing = world.rows.find(
        (row) => row.id !== actor.id && row.state === 'live' && row.hash === actor.hash,
      );
      if (existing === undefined) {
        actor.pc = 6;
      } else {
        actor.candidate = existing.id;
        actor.pc = 5;
      }
      return;
    }
    case 5: {
      // Adopt: conditional update that also restarts the unreferenced clock.
      const candidate = rowOf(world, actor.candidate);
      const adoptable =
        variant === 'adopt-unchecked'
          ? candidate !== undefined
          : candidate?.state === 'live' && candidate.hash === actor.hash;
      if (candidate !== undefined && adoptable) {
        if (candidate.state !== 'live') violation(world, `adopted a ${candidate.state} copy`);
        if (candidate.unrefSince !== null) candidate.unrefSince = world.now;
        actor.result = `adopted:${String(candidate.id)}`;
        actor.pc = 12;
      } else {
        actor.pc = 4;
      }
      return;
    }
    case 6: {
      // Publish: one conditional update; the partial unique index forbids a second live copy per hash.
      if (self?.state !== 'pending') {
        actor.result = 'upload_expired';
        actor.pc = 12;
        return;
      }
      if (variant !== 'publish-ignores-expiry' && world.now >= self.expiresAt) {
        actor.result = 'upload_expired';
        actor.pc = 12;
        return;
      }
      if (world.now >= self.expiresAt)
        violation(world, `expired upload ${String(self.id)} published`);
      const clash =
        variant !== 'hash-addressed' &&
        world.rows.some(
          (row) => row.id !== self.id && row.state === 'live' && row.hash === actor.hash,
        );
      if (clash) {
        actor.pc = 4;
        return;
      }
      self.state = 'live';
      self.unrefSince = world.now;
      actor.result = `published:${String(self.id)}`;
      actor.pc = DONE;
      return;
    }
    case 12: {
      // Discard own copy: claim the own pending row (conditional); whoever claims it unlinks it.
      if (self?.state === 'pending') {
        claim(world, self, actor, timings);
        actor.pc = 13;
      } else {
        actor.pc = DONE;
      }
      return;
    }
    default: {
      cleanupStep(world, actor, variant, 13);
    }
  }
}

function stepReferencer(world: World, actor: Actor, variant: Variant): void {
  // One transaction: touch the media row (clears the unreferenced mark) and insert the reference.
  const row = rowOf(world, actor.target);
  if (row?.state === 'live') {
    if (variant !== 'ref-no-touch') row.unrefSince = null;
    world.refs.push(row.id);
    actor.result = 'referenced';
  } else {
    actor.result = 'attachment_unavailable';
  }
  actor.pc = DONE;
}

function stepPurger(world: World, actor: Actor): void {
  // One transaction: drop the reference(s) of the purged revisions, then withdraw an orphaned copy.
  const row = rowOf(world, actor.target);
  const index = world.refs.indexOf(actor.target);
  if (index >= 0) world.refs.splice(index, 1);
  if (row?.state === 'live' && !world.refs.includes(row.id)) {
    row.state = 'withdrawn';
    row.withdrawnAt = world.now;
    row.unrefSince = null;
    actor.result = 'withdrawn';
  } else {
    actor.result = 'kept';
  }
  actor.pc = DONE;
}

function stepGc(world: World, actor: Actor, variant: Variant, timings: Timings): void {
  if (actor.pc === 0) {
    const eligible = world.rows.find((row) => {
      if (row.state === 'withdrawn')
        return row.withdrawnAt !== null && row.withdrawnAt <= world.now - timings.grace;
      if (row.state !== 'live') return false;
      const aged = row.unrefSince !== null && row.unrefSince <= world.now - timings.grace;
      // Defense in depth (not relied on): no reference row.
      return variant === 'ref-no-touch' ? aged : aged && !world.refs.includes(row.id);
    });
    if (eligible === undefined) {
      actor.result = 'nothing';
      actor.pc = DONE;
      return;
    }
    claim(world, eligible, actor, timings);
    actor.result = `claimed:${String(eligible.id)}`;
    actor.pc = 1;
    return;
  }
  cleanupStep(world, actor, variant, 1);
}

function stepRecovery(world: World, actor: Actor, variant: Variant, timings: Timings): void {
  if (actor.pc === 0) {
    const stale = world.rows.find(
      (row) =>
        (row.state === 'pending' && row.expiresAt + timings.sweepMargin < world.now) ||
        (row.state === 'retiring' && (row.claimExpiresAt ?? 0) < world.now),
    );
    if (stale === undefined) {
      actor.result = 'nothing';
      actor.pc = DONE;
      return;
    }
    // Conditional re-claim: a pending row, or a retiring row whose lease expired, gets a new token.
    stale.state = 'retiring';
    stale.claimToken = world.nextToken++;
    stale.claimExpiresAt = world.now + timings.claimLease;
    actor.id = stale.id;
    actor.token = stale.claimToken;
    actor.result = `claimed:${String(stale.id)}`;
    actor.pc = 1;
    return;
  }
  cleanupStep(world, actor, variant, 1);
}

function stepClock(world: World, actor: Actor): void {
  const jump = actor.jumps[actor.pc];
  if (jump !== undefined) world.now += jump;
  actor.pc += 1;
  if (actor.pc >= actor.jumps.length) actor.pc = DONE;
}

export function stepActor(world: World, actor: Actor, variant: Variant, timings: Timings): void {
  switch (actor.kind) {
    case 'uploader':
      stepUploader(world, actor, variant, timings);
      break;
    case 'referencer':
      stepReferencer(world, actor, variant);
      break;
    case 'purger':
      stepPurger(world, actor);
      break;
    case 'gc':
      stepGc(world, actor, variant, timings);
      break;
    case 'recovery':
      stepRecovery(world, actor, variant, timings);
      break;
    case 'clock':
      stepClock(world, actor);
      break;
  }
}

// -------------------------------------------------------------------------------- invariants

/** Safety properties that must hold after every single step. */
export function safetyViolations(world: World, variant: Variant): string[] {
  const found = [...world.violations];
  const liveHashes = new Set<string>();
  for (const row of world.rows) {
    if (row.state === 'live' && row.hash !== null) {
      if (!world.files.includes(objectPath(variant, row.hash, row.id)))
        found.push(`live copy ${String(row.id)} has lost its bytes`);
      if (variant !== 'hash-addressed' && liveHashes.has(row.hash))
        found.push(`two live copies share hash ${row.hash}`);
      liveHashes.add(row.hash);
      if (world.refs.includes(row.id) && row.unrefSince !== null)
        found.push(`referenced copy ${String(row.id)} is marked unreferenced`);
    }
  }
  for (const id of world.refs) {
    if (rowOf(world, id)?.state !== 'live')
      found.push(`reference to ${String(id)}, which is not a live copy`);
  }
  if (new Set(world.issued).size !== world.issued.length) found.push('a copy id was reused');
  return [...new Set(found)];
}

/** Properties of a quiescent system after recovery has run to completion. */
export function quiescentViolations(world: World, variant: Variant): string[] {
  const found = safetyViolations(world, variant);
  for (const row of world.rows) {
    if (row.state === 'pending' || row.state === 'retiring')
      found.push(`row ${String(row.id)} is stuck in ${row.state}`);
  }
  const expected = new Set<string>();
  for (const row of world.rows) {
    if ((row.state === 'live' || row.state === 'withdrawn') && row.hash !== null)
      expected.add(objectPath(variant, row.hash, row.id));
  }
  for (const file of world.files) {
    if (!expected.has(file)) found.push(`leaked file ${file}`);
  }
  return [...new Set(found)];
}

/** Run recovery (expired pending rows, expired claims) to a fixed point, as after a restart. */
export function recover(world: World, variant: Variant, timings: Timings): void {
  world.now += timings.pendingTtl + timings.sweepMargin + timings.claimLease + 1;
  for (let round = 0; round < 8; round += 1) {
    const before = JSON.stringify(world);
    const actor = newActor('recovery', 'recovery');
    while (actor.pc !== DONE) stepActor(world, actor, variant, timings);
    sweepRowlessFiles(world);
    if (JSON.stringify(world) === before) break;
  }
}

/**
 * Orphan-file sweep: a file whose id has no row at all can never be published (ids are never
 * reused and a row is always committed before its first file), so it is unlinked.
 */
export function sweepRowlessFiles(world: World): void {
  world.files = world.files.filter((file) => {
    const match = /(?:^incoming\/|-)(\d+)$/.exec(file);
    if (match?.[1] === undefined) return true;
    return rowOf(world, Number(match[1])) !== undefined;
  });
}

// ----------------------------------------------------------------------------------- building

/** The JSON form of a scenario, as written in spec/vectors/media/lifecycle.json. */
export interface ScenarioSpec {
  seed?: { hash: string; unreferenced_for_seconds?: number; references?: number }[];
  actors: {
    name: string;
    kind: ActorKind;
    hash?: string;
    target?: number;
    jumps_seconds?: number[];
    crashable?: boolean;
  }[];
}

export function buildScenario(spec: ScenarioSpec, variant: Variant): Scenario {
  const world = newWorld();
  for (const seed of spec.seed ?? []) {
    seedLive(world, seed.hash, {
      unreferencedFor: seed.unreferenced_for_seconds ?? 0,
      references: seed.references ?? 0,
      variant,
    });
  }
  const actors = spec.actors.map((actor) => {
    const options: Parameters<typeof newActor>[2] = {};
    if (actor.hash !== undefined) options.hash = actor.hash;
    if (actor.target !== undefined) options.target = actor.target;
    if (actor.jumps_seconds !== undefined) options.jumps = actor.jumps_seconds;
    if (actor.crashable !== undefined) options.crashable = actor.crashable;
    return newActor(actor.name, actor.kind, options);
  });
  return { world, actors };
}

// ------------------------------------------------------------------------------- exploration

export interface Scenario {
  world: World;
  actors: Actor[];
}

interface Node extends Scenario {
  trace: string[];
}

export interface Exploration {
  states: number;
  terminals: number;
  /** First violation found, with the schedule that reaches it; undefined when the protocol holds. */
  failure?: { violations: string[]; trace: string[] };
}

function enabled(actor: Actor): ('step' | 'crash')[] {
  if (actor.pc === DONE || actor.dead) return [];
  return actor.crashable && actor.pc > 0 ? ['step', 'crash'] : ['step'];
}

/** Depth-first search of every interleaving and every crash point, memoized on the whole state. */
export function explore(initial: Scenario, variant: Variant, timings: Timings): Exploration {
  const seen = new Set<string>();
  const result: Exploration = { states: 0, terminals: 0 };
  const stack: Node[] = [{ ...clone(initial), trace: [] }];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) break;
    const key = JSON.stringify([node.world, node.actors]);
    if (seen.has(key)) continue;
    seen.add(key);
    result.states += 1;
    const bad = safetyViolations(node.world, variant);
    if (bad.length > 0) {
      result.failure = { violations: bad, trace: node.trace };
      return result;
    }
    let any = false;
    for (const [index, actor] of node.actors.entries()) {
      for (const action of enabled(actor)) {
        any = true;
        const next: Node = { ...clone({ world: node.world, actors: node.actors }), trace: [] };
        const target = next.actors[index];
        if (target === undefined) continue;
        if (action === 'crash') target.dead = true;
        else stepActor(next.world, target, variant, timings);
        next.trace = [
          ...node.trace,
          `${action === 'crash' ? '!' : ''}${actor.name}@${String(actor.pc)}`,
        ];
        stack.push(next);
      }
    }
    if (!any) {
      result.terminals += 1;
      const finished = clone(node.world);
      recover(finished, variant, timings);
      const final = quiescentViolations(finished, variant);
      if (final.length > 0) {
        result.failure = { violations: final, trace: node.trace };
        return result;
      }
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------- schedules

export interface ScheduleOutcome {
  results: Record<string, string>;
  rows: { id: number; state: RowState }[];
  files: string[];
  violations: string[];
}

/** Run an explicit schedule: "name" is one step of that actor, "!name" crashes it. */
export function runSchedule(
  scenario: Scenario,
  schedule: string[],
  variant: Variant,
  timings: Timings,
  options: { recoverAtEnd: boolean },
): ScheduleOutcome {
  const { world, actors } = clone(scenario);
  for (const entry of schedule) {
    const crash = entry.startsWith('!');
    const name = crash ? entry.slice(1) : entry;
    const actor = actors.find((candidate) => candidate.name === name);
    if (actor === undefined) throw new Error(`schedule names unknown actor ${name}`);
    if (!enabled(actor).includes(crash ? 'crash' : 'step'))
      throw new Error(`schedule entry ${entry} is not enabled (pc ${String(actor.pc)})`);
    if (crash) actor.dead = true;
    else stepActor(world, actor, variant, timings);
    const bad = safetyViolations(world, variant);
    if (bad.length > 0) return summarize(world, actors, bad);
  }
  if (options.recoverAtEnd) recover(world, variant, timings);
  return summarize(
    world,
    actors,
    options.recoverAtEnd ? quiescentViolations(world, variant) : safetyViolations(world, variant),
  );
}

function summarize(world: World, actors: Actor[], violations: string[]): ScheduleOutcome {
  const results: Record<string, string> = {};
  for (const actor of actors) results[actor.name] = actor.result;
  return {
    results,
    rows: world.rows.map((row) => ({ id: row.id, state: row.state })).sort((a, b) => a.id - b.id),
    files: [...world.files].sort(),
    violations,
  };
}
