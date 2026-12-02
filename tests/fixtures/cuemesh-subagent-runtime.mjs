import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import readline from 'node:readline';

const [kind, fixtureRoot] = process.argv.slice(2);
if (!kind || !fixtureRoot) throw new Error('Fixture kind and root are required.');

const flag = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : '';
};
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const isFile = (name) => access(join(fixtureRoot, name)).then(() => true, () => false);
const waitForFile = async (name, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isFile(name)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${name}.`);
};
const assistant = (text) => send({
  type: 'assistant',
  message: { model: 'cuemesh-fixture', content: [{ type: 'text', text }] },
});
const complete = (text) => {
  send({ type: 'result', result: text, usage: { input_tokens: 1, output_tokens: 1 } });
  setTimeout(() => process.exit(0), 10);
};

const blocks = (message) => message?.message?.content?.filter((block) => block?.type === 'text') ?? [];
const joined = (items) => items.map((item) => item.text ?? '').join('\n');
const latest = (text) => {
  const marker = 'Latest user message:\n';
  const offset = text.lastIndexOf(marker);
  return (offset >= 0 ? text.slice(offset + marker.length) : text).trim();
};

function plan() {
  return ['```cuemesh-subagents', JSON.stringify({ children: [
    {
      agent_id: 'child-alpha',
      label: 'alpha',
      task: 'verify alpha',
      instructions: 'DYNAMIC_ALPHA',
      skill_ids: ['active'],
    },
    {
      agent_id: 'child-beta',
      label: 'beta',
      task: 'hold beta',
      instructions: 'DYNAMIC_BETA',
      skill_ids: ['active'],
    },
  ] }), '```'].join('\n');
}

async function respond(message) {
  const prompt = blocks(message);
  const context = joined(prompt);
  const current = latest(prompt.at(-1)?.text ?? '');
  const guidance = flag('--append-system-prompt');

  if (kind === 'main') {
    if (current === 'verify selected guidance') {
      if (!guidance.includes('SKILL_GUIDANCE_ON') || guidance.includes('SKILL_GUIDANCE_OFF')) {
        throw new Error('Per-run Skill selection did not reach the Agent as expected.');
      }
      return complete('SKILL_SELECTION_OK');
    }
    if (current.startsWith('Summarize these completed subagent results')) {
      return complete('MAIN_AUTO_HANDOFF_OK');
    }
    if (!guidance.includes('Candidate agents')) {
      throw new Error('Parent guidance did not include candidate agents.');
    }
    if (!/create two subagents/i.test(current)) {
      throw new Error(`Unexpected parent prompt: ${current}`);
    }
    return complete(plan());
  }

  const expectedGuidance = `DYNAMIC_${kind.toUpperCase()}`;
  if (!guidance.includes(expectedGuidance)
      || !guidance.includes('SKILL_GUIDANCE_ON')
      || guidance.includes('SKILL_GUIDANCE_OFF')) {
    throw new Error(`Child guidance snapshot is invalid: ${guidance}`);
  }

  if (current === 'follow up') {
    if (!context.includes('CHILD_ALPHA_RESULT')) {
      throw new Error('Child follow-up did not include prior conversation history.');
    }
    assistant('CHILD_ALPHA_');
    await new Promise((resolve) => setTimeout(resolve, 150));
    assistant('FOLLOWUP_OK');
    return complete('CHILD_ALPHA_FOLLOWUP_OK');
  }

  await writeFile(join(fixtureRoot, `started-${kind}`), String(process.pid));
  if (kind === 'alpha') {
    await waitForFile('started-beta');
    assistant('CHILD_ALPHA_');
    await new Promise((resolve) => setTimeout(resolve, 150));
    assistant('RESULT');
    return complete('CHILD_ALPHA_RESULT');
  }

  if (kind === 'beta' && current === 'hold beta') {
    await writeFile(join(fixtureRoot, 'held-beta'), String(process.pid));
    setInterval(() => {}, 1_000);
    return undefined;
  }

  throw new Error(`Unexpected ${kind} prompt: ${current}`);
}

const input = readline.createInterface({ input: process.stdin });
input.on('line', (line) => {
  void respond(JSON.parse(line)).catch((error) => {
    send({ type: 'result', is_error: true, result: error instanceof Error ? error.message : String(error) });
    setTimeout(() => process.exit(1), 10);
  });
});
