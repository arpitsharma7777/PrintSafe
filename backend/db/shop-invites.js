require("dotenv").config({ quiet: true });

const { open } = require("node:fs/promises");
const pool = require("../src/config/db");
const { isValidUuid } = require("../src/utils/validators");
const { createInvitation, listInvitations, revokeInvitation } = require("../src/modules/auth/registration.service");

async function main([operation, ...args]) {
  if (operation === "create" && args.length === 3 && args[1] === "--out") {
    const file = await open(args[2], "wx", 0o600);
    let invitation;
    try {
      invitation = await createInvitation(args[0]);
      await file.writeFile(invitation.code + "\n");
      await file.close();
    } catch (error) {
      await file.close().catch(() => {});
      if (invitation) {
        try { await revokeInvitation(invitation.id); } catch {
          console.error(`Manually revoke invitation ${invitation.id} before using the output file.`);
        }
      }
      throw error;
    }
    console.log(`Invitation ${invitation.id} expires at ${invitation.expires_at.toISOString()}. Code written to the requested file.`);
  } else if (operation === "list" && args.length === 0) {
    console.log(JSON.stringify(await listInvitations(), null, 2));
  } else if (operation === "revoke" && args.length === 1 && isValidUuid(args[0])) {
    if (!await revokeInvitation(args[0])) throw new Error("Invitation is unavailable for revocation");
    console.log("Invitation revoked.");
  } else {
    console.error("Usage: node db/shop-invites.js create <email> --out <new-file> | list | revoke <id>");
    process.exitCode = 1;
  }
}

main(process.argv.slice(2)).catch(() => {
  console.error("Invitation command failed. Check the database, command arguments, and output permissions.");
  process.exitCode = 1;
}).finally(() => pool.end());
