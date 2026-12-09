import { expect, test } from "vitest";
import { MaybeRecorded } from "./actions/errors.ts";
import { buildMember } from "./testing/fixtures.ts";
import { memberEventIncident } from "./member-event-intake.ts";

test("a member event that could not be recorded names the member and the repair", () => {
  const member = buildMember({ userId: "77" });
  const incident = memberEventIncident(
    { type: "memberJoined", member, guildName: "G", joinedAt: null },
    new MaybeRecorded("Could not confirm.", "Check."),
  );
  expect(incident.triggeredBy).toBe("A member joining: <@77>");
  expect(incident.todo).toContain("`member:` <@77>");
  expect(incident.todo).toContain("may have been recorded");
  expect(incident.key).toBe(
    memberEventIncident(
      {
        type: "memberJoined",
        member: buildMember({ userId: "78" }),
        guildName: "G",
        joinedAt: null,
      },
      new MaybeRecorded("Could not confirm.", "Check."),
    ).key,
  );
});
