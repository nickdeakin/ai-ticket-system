/**
 * Resolve the next story and the next task for one timer firing.
 *
 * Does not launch an agent. Prints one JSON object on stdout:
 *   { story: null }                         — no open user story
 *   { story, closed: true }                 — story had no tasks left; marked done
 *   { story, busy: true, in_progress }      — some other task on the story is in progress
 *   { story, task, type, role_file, agent, resume }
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

interface Summary {
  key: string;
  type: string;
  status: string;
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
    const message =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error?: { message?: string } }).error?.message ?? res.statusText)
        : res.statusText;
    throw new Error(`${method} ${path} → ${res.status} ${message}`);
  }
  return data;
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

try {
  const picked = (await api('/stories/next')) as { story: Summary | null };
  if (!picked.story) {
    print({ story: null });
    process.exit(0);
  }

  const storyKey = picked.story.key;
  const work = (await api(`/tickets/${encodeURIComponent(storyKey)}/next`)) as {
    in_progress: Summary[];
    next: Summary | null;
    all_complete: boolean;
  };

  if (work.all_complete && work.next === null) {
    await api(`/tickets/${encodeURIComponent(storyKey)}`, 'PATCH', { status: 'done', updated_by: 'system' });
    print({ story: storyKey, closed: true });
    process.exit(0);
  }

  const next = work.next;
  if (!next) {
    print({ story: storyKey, task: null });
    process.exit(0);
  }

  const others = work.in_progress.filter((t) => t.key !== next.key);
  if (others.length > 0) {
    print({ story: storyKey, busy: true, in_progress: others.map((t) => t.key) });
    process.exit(0);
  }

  const role = ROLES[next.type] ?? { role_file: null, agent: null };
  print({
    story: storyKey,
    task: next.key,
    type: next.type,
    role_file: role.role_file,
    agent: role.agent,
    resume: next.status === 'in_progress',
  });
} catch (err) {
  console.error(`[next] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
