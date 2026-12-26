/* eslint-disable no-console -- operator-facing CLI */
import { open } from 'node:fs/promises';
import { z } from 'zod';

const operatorId = z.guid();
const command = z.union([
  z.tuple([z.literal('issue'), operatorId, z.enum(['pt', 'recruiter']), z.email().max(255), z.string().min(1)]),
  z.tuple([z.enum(['disable', 'enable']), operatorId, z.guid()]),
  z.tuple([z.enum(['pause', 'resume', 'reset']), operatorId]),
  z.tuple([z.literal('status')]),
]).safeParse(process.argv.slice(2));

async function main() {
  if (!command.success) {
    console.error('Usage: pilot-access issue <operator-id> <pt|recruiter> <email> <new-private-file>');
    console.error('       pilot-access <disable|enable> <operator-id> <user-id>');
    console.error('       pilot-access <pause|resume|reset> <operator-id>');
    console.error('       pilot-access status');
    process.exitCode = 1;
    return;
  }

  const { db } = await import('../src/server/db');
  try {
    const { issuePilotInvite, setPilotAccessDisabled } = await import('../src/server/dal/pilot-access');
    const [action] = command.data;
    if (action === 'issue') {
      const [, actor, role, email, output] = command.data;
      const file = await open(output, 'wx', 0o600);
      try {
        const code = await issuePilotInvite(actor, email, role);
        await file.writeFile(code + '\n');
      } finally {
        await file.close();
      }
      console.log('Pilot invite written to the private output file.');
    } else if (action === 'disable' || action === 'enable') {
      const [, actor, target] = command.data;
      const changed = await setPilotAccessDisabled(actor, target, action === 'disable');
      console.log(changed ? 'Pilot access updated.' : 'No matching pilot access required an update.');
    } else {
      const { getPilotGenerationStatus, updatePilotGeneration } = await import('../src/server/dal/pilot-generation');
      if (action !== 'status') {
        const [, actor] = command.data;
        await updatePilotGeneration(actor, action);
      }
      console.log(await getPilotGenerationStatus());
    }
  } finally {
    await db.end();
  }
}

void main().catch(() => {
  console.error('Pilot access command failed.');
  process.exitCode = 1;
});
