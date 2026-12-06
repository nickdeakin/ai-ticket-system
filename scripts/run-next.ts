/**
 * Resolve the next story and the next task for one timer firing.
 *
 * Does not launch an agent. Prints one JSON object on stdout. Every object
 * includes `feature` (key or null) and `feature_title` (string or null).
 *
 *   { story: null, feature: null, feature_title: null }
 *   { story: null, feature, feature_title, feature_closed: true }
 *   { feature, feature_title, story, closed: true, feature_closed?: true }
 *   { feature, feature_title, story, blocked: true, waiting_on }
 *   { feature, feature_title, story, busy: true, in_progress }
 *   { feature, feature_title, story, task, type, role_file, agent, resume }
 *
 * Exit 0 for idle, closed, feature-closed, blocked, busy, and ready.
 * Exit 1 on an unexpected HTTP error, or when the next ticket is not a stage.
 * Stderr is prefixed with `[next]` and stdout is empty on those failures.
 *
 * Optional printer for a human. A timer firing does not run this script.
 * The agent follows Example usage/AGENTS.md and makes these HTTP calls itself.
 *
 * Usage: npm run next
 * Base URL: $TICKET_BASE_URL, or http://127.0.0.1:$PORT/api (PORT defaults to 4000).
 */
const base = (process.env.TICKET_BASE_URL ?? `http://127.0.0.1:${process.env.PORT ?? '4000'}/api`).replace(/\/$/, '');

const ROLES: Record<string, { role_file: string; agent: string }> = {
  design_task: { role_file: 'Example usage/roles/designer.md', agent: 'agent:designer' },
  code_task: { role_file: 'Example usage/roles/coder.md', agent: 'agent:coder' },
  document_task: { role_file: 'Example usage/roles/documenter.md', agent: 'agent:documenter' },
  test_task: { role_file: 'Example usage/roles/tester.md', agent: 'agent:tester' },
};

const STAGE_TYPES = new Set(['design_task', 'code_task', 'document_task', 'test_task']);

interface Summary {
  key: string;
  title?: string;
  type: string;
  status: string;
}

interface StoryPick {
  story: Summary | null;
  feature: Summary | null;
  close_feature?: boolean;
  pinned?: boolean;
}

interface Work {
  in_progress: Summary[];
  next: Summary | null;
  all_complete: boolean;
  blocked_by?: Summary[];
}

class ApiFailure extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function api(path: string, method = 'GET', body?: unknown): Promise<unknown> {
  const res = await fetch(base + path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const error =
      data && typeof data === 'object' && 'error' in data
        ? (data as { error?: { code?: string; message?: string } }).error
        : undefined;
    const message = error?.message ?? res.statusText;
    throw new ApiFailure(res.status, error?.code ?? '', `${method} ${path} → ${res.status} ${message}`);
  }
  return data;
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function featureFields(feature: Summary | null): { feature: string | null; feature_title: string | null } {
  return { feature: feature?.key ?? null, feature_title: feature?.title ?? null };
}

function withPin(body: Record<string, unknown>, picked: StoryPick): Record<string, unknown> {
  if (picked.pinned) body.pinned = true;
  return body;
}

function waitingKey(message: string, blocked: Summary[]): string | null {
  const match = message.match(/waiting on (AGT-\d+)/);
  if (match) return match[1];
  return blocked[0]?.key ?? null;
}

try {
  const picked = (await api('/stories/next')) as StoryPick;
  const fields = featureFields(picked.feature);

  if (picked.close_feature && picked.feature) {
    await api(`/tickets/${encodeURIComponent(picked.feature.key)}`, 'PATCH', {
      status: 'done',
      updated_by: 'system',
    });
    print(withPin({ story: null, ...fields, feature_closed: true }, picked));
    process.exit(0);
  }

  if (!picked.story) {
    print({ story: null, feature: null, feature_title: null });
    process.exit(0);
  }

  const storyKey = picked.story.key;
  const work = (await api(`/tickets/${encodeURIComponent(storyKey)}/next`)) as Work;
  const blockedBy = work.blocked_by ?? [];

  if (blockedBy.length > 0) {
    print(withPin({ ...fields, story: storyKey, blocked: true, waiting_on: blockedBy[0].key }, picked));
    process.exit(0);
  }

  if (work.all_complete && work.next === null) {
    try {
      await api(`/tickets/${encodeURIComponent(storyKey)}`, 'PATCH', { status: 'done', updated_by: 'system' });
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'blocked_by_dependencies') {
        print(withPin({ ...fields, story: storyKey, blocked: true, waiting_on: waitingKey(err.message, blockedBy) }, picked));
        process.exit(0);
      }
      throw err;
    }

    const printed: Record<string, unknown> = { ...fields, story: storyKey, closed: true };
    if (picked.feature?.key) {
      const featureWork = (await api(`/tickets/${encodeURIComponent(picked.feature.key)}/next`)) as Work;
      if (featureWork.all_complete) {
        await api(`/tickets/${encodeURIComponent(picked.feature.key)}`, 'PATCH', {
          status: 'done',
          updated_by: 'system',
        });
        printed.feature_closed = true;
      }
    }
    print(withPin(printed, picked));
    process.exit(0);
  }

  const next = work.next;
  if (!next) {
    throw new Error(`GET /tickets/${storyKey}/next returned no task`);
  }

  const others = work.in_progress.filter((t) => t.key !== next.key);
  if (others.length > 0) {
    print(withPin({ ...fields, story: storyKey, busy: true, in_progress: others.map((t) => t.key) }, picked));
    process.exit(0);
  }

  if (!STAGE_TYPES.has(next.type)) {
    throw new Error(`next task ${next.key} has type ${next.type}, expected a stage`);
  }

  const role = ROLES[next.type];
  print(withPin({
    ...fields,
    story: storyKey,
    task: next.key,
    type: next.type,
    role_file: role.role_file,
    agent: role.agent,
    resume: next.status === 'in_progress',
  }, picked));
} catch (err) {
  console.error(`[next] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
