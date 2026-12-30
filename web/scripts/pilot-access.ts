/* eslint-disable no-console -- operator-facing CLI */
import { open, unlink } from 'node:fs/promises';
import { z } from 'zod';
import { PILOT_REMINDER } from '../src/lib/pilot';

const operatorId = z.guid();
const command = z.union([
  z.tuple([z.literal('issue'), operatorId, z.enum(['pt', 'recruiter']), z.email().max(255), z.string().min(1)]),
  z.tuple([z.literal('revoke'), operatorId, z.email().max(255)]),
  z.tuple([z.enum(['disable', 'enable', 'extend']), operatorId, z.guid()]),
  z.tuple([z.enum(['pause', 'resume', 'reset', 'dictation-on', 'dictation-off']), operatorId]),
  z.tuple([z.literal('status')]),
]).safeParse(process.argv.slice(2));

async function main() {
  if (!command.success) {
    console.error('Usage: pilot-access issue <operator-id> <pt|recruiter> <email> <new-private-file>');
    console.error('       pilot-access revoke <operator-id> <invited-email>');
    console.error('       pilot-access <disable|enable|extend> <operator-id> <user-id>');
    console.error('       pilot-access <pause|resume|reset|dictation-on|dictation-off> <operator-id>');
    console.error('       pilot-access status');
    process.exitCode = 1;
    return;
  }

  const { db } = await import('../src/server/db');
  try {
    const { extendPilotAccess, issuePilotInvite, revokePilotInvites, setPilotAccessDisabled } = await import('../src/server/dal/pilot-access');
    const [action] = command.data;
    if (action === 'issue') {
      const [, actor, role, email, output] = command.data;
      const file = await open(output, 'wx', 0o600);
      let inviteIssued = false;
      try {
        const code = await issuePilotInvite(actor, email, role);
        inviteIssued = true;
        await file.writeFile(code + '\n');
      } finally {
        await file.close().finally(async () => {
          if (!inviteIssued) await unlink(output);
        });
      }
      console.log('Pilot invite written to the private output file.');
      console.log(`Include this when you send it: "${PILOT_REMINDER}"`);
    } else if (action === 'revoke') {
      const [, actor, email] = command.data;
      const revoked = await revokePilotInvites(actor, email);
      if (revoked === 0) {
        console.error('No unredeemed invite matches that email. Check the address, or use disable if the invite was redeemed.');
        process.exitCode = 1;
        return;
      }
      console.log(`Unredeemed pilot invites revoked: ${revoked}`);
    } else if (action === 'disable' || action === 'enable') {
      const [, actor, target] = command.data;
      const result = await setPilotAccessDisabled(actor, target, action === 'disable');
      if (result === 'not_found') {
        console.error('No pilot access exists for that user ID. Nothing was changed.');
        process.exitCode = 1;
        return;
      }
      console.log(result === 'changed' ? 'Pilot access updated.' : `Pilot access was already ${action}d.`);
    } else if (action === 'extend') {
      const [, actor, target] = command.data;
      const grant = await extendPilotAccess(actor, target);
      if (!grant) {
        console.error('No pilot access exists for that user ID. Nothing was changed.');
        process.exitCode = 1;
        return;
      }
      console.log(`Pilot access now ends ${grant.expiresAt.toISOString()}.`);
      if (grant.disabled) console.log('This account is still disabled. Use enable to restore sign-in.');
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

void main().catch((error: unknown) => {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  const safeCode = typeof code === 'string' && /^(?:[0-9A-Z]{5}|E[A-Z0-9_]{1,30})$/.test(code) ? code : undefined;
  const hint = safeCode === '23503' ? ' Verify the operator ID exists in this database.' : '';
  console.error(`Pilot access command failed${safeCode ? ` (${safeCode})` : ''}.${hint}`);
  process.exitCode = 1;
});
