import { sql, type AnyColumn } from "drizzle-orm";
import type { Db } from "../../src/db/client.ts";
import { refuseUnlessDisposable } from "../../src/db/disposable.ts";
import { division, eventTier, meritType } from "../../src/db/schema/index.ts";

export type MeritTypeCode = (typeof meritType.$inferInsert)["code"];
type DivisionKind = (typeof division.$inferInsert)["kind"];

const meritTypeRows: readonly [
  MeritTypeCode,
  string,
  string,
  number,
  boolean,
][] = [
  ["TIER_0", "Tier 0", "Casual Op", 0, false],
  ["TIER_1", "Tier 1", "Experienced Op", 1, false],
  ["TIER_2", "Tier 2", "Advanced Op", 1, false],
  ["TIER_3", "Tier 3", "Elite Op", 3, false],
  ["TRAINING", "Training", "Training Op", 2, false],
  ["COMMANDER_MERIT", "Commander Merit", "Commander merit", 1, true],
  [
    "CENTURION_HOST_MERIT",
    "Centurion Host Merit",
    "Centurion host merit",
    2,
    true,
  ],
  ["TESSERARIUS_MERIT", "Tesserarius Merit", "Tesserarius merit", 4, true],
  ["DEMERIT", "Demerit", "Demerit", -1, true],
];

export const MERIT_TYPES = meritTypeRows.map(
  ([code, name, description, meritAmount, isManualAwardable]) => ({
    code,
    name,
    description,
    meritAmount,
    isManualAwardable,
  }),
);

export const EVENT_TIERS = (
  ["TIER_0", "TIER_1", "TIER_2", "TIER_3", "TRAINING"] as const
).map((code, displayOrder) => {
  const type = MERIT_TYPES.find((row) => row.code === code);
  return {
    code,
    name: type?.name ?? code,
    description: type?.description ?? code,
    meritTypeCode: code,
    displayOrder,
  };
});

const DIVISION_ROWS = [
  ["LGN", "Legionnaire", "LEGIONNAIRE", "LGN", true],
  ["INT", "Initiate", "INITIATE", "INT", false],
  ["RES", "Reserve", "RESERVE", "RES", true],
  ["ANG", "Angels", "SPECIAL", "ANG", true],
  ["CENT", "Centurion", "SPECIAL", null, true],
  ["OPT", "Optio", "SPECIAL", null, true],
  ["AMB", "Ambassador", "SPECIAL", "AMB", false],
  ["AFK", "On Leave of Absence", "SPECIAL", "AFK", true],
  ["EXEC", "Executive", "STAFF", "EXEC", false],
  ["PRA", "CMD ★", "STAFF", "CMD ★", false],
  ["SEC", "Security", "STAFF", "SEC", false],
  ["TECH", "Tech Dept", "STAFF", "TECH", false],
  ["TECHDEPT", "Tech Department", "STAFF", "TECH", false],
  ["CMD", "Commander", "STAFF", "CMD", false],
  ["CMDN", "Navy Commander", "STAFF", "CMD-N", false],
  ["CMDM", "Marines Commander", "STAFF", "CMD-M", false],
  ["CMDS", "Support Commander", "STAFF", "CMD-S", false],
  ["QRM", "Quartermaster", "STAFF", "QRM", false],
  ["TIR", "Tirones", "STAFF", "TIR", false],
  ["SOL", "Staff on Leave", "STAFF", "SOL", false],
  ["NVY-L", "Navy Lancearius", "LANCEARIUS", "NVY-L", true],
  ["MRN-L", "Marines Lancearius", "LANCEARIUS", "MRN-L", true],
  ["SUP-L", "Support Lancearius", "LANCEARIUS", "SUP-L", true],
  ["NVY", "Navy", "NAVY", "NVY", true],
  ["MRN", "Marines", "MARINES", "MRN", true],
  ["SUP", "Support", "SUPPORT", "SUP", true],
] as const satisfies readonly (readonly [
  string,
  string,
  DivisionKind,
  string | null,
  boolean,
])[];

export const DIVISIONS = DIVISION_ROWS.map(
  ([code, name, kind, displayNamePrefix, showRank]) => ({
    code,
    name,
    kind,
    displayNamePrefix,
    showRank,
  }),
);

export type DivisionCode = (typeof DIVISION_ROWS)[number][0];

export type RoleIds = Readonly<Partial<Record<DivisionCode, string | null>>>;

export type Reference = {
  readonly meritTypes: ReadonlyMap<
    MeritTypeCode,
    { id: number; meritAmount: number }
  >;
  readonly eventTiers: ReadonlyMap<string, number>;
};

const excluded = (column: AnyColumn) => sql.raw(`excluded."${column.name}"`);

export async function seedReference(
  db: Db,
  roleIds: RoleIds,
): Promise<Reference> {
  const current = await db.execute<{ name: string }>(
    sql`select current_database() as name`,
  );
  refuseUnlessDisposable(current.rows[0]?.name ?? "", "seed");
  return db.transaction(async (tx) => {
    const types = await tx
      .insert(meritType)
      .values(MERIT_TYPES)
      .onConflictDoUpdate({
        target: meritType.code,
        set: {
          name: excluded(meritType.name),
          description: excluded(meritType.description),
          meritAmount: excluded(meritType.meritAmount),
          isManualAwardable: excluded(meritType.isManualAwardable),
        },
      })
      .returning({
        id: meritType.id,
        code: meritType.code,
        meritAmount: meritType.meritAmount,
      });
    const meritTypes = new Map(types.map(({ code, ...rest }) => [code, rest]));
    const tiers = await tx
      .insert(eventTier)
      .values(
        EVENT_TIERS.map(({ meritTypeCode, ...tier }) => ({
          ...tier,
          meritTypeId: meritTypes.get(meritTypeCode)?.id ?? 0,
        })),
      )
      .onConflictDoUpdate({
        target: eventTier.code,
        set: {
          name: excluded(eventTier.name),
          description: excluded(eventTier.description),
          meritTypeId: excluded(eventTier.meritTypeId),
          displayOrder: excluded(eventTier.displayOrder),
          updatedAt: excluded(eventTier.updatedAt),
        },
      })
      .returning({ id: eventTier.id, code: eventTier.code });
    await tx
      .insert(division)
      .values(
        DIVISIONS.map((row) => ({
          ...row,
          discordRoleId: roleIds[row.code] ?? null,
        })),
      )
      .onConflictDoUpdate({
        target: division.code,
        set: {
          name: excluded(division.name),
          kind: excluded(division.kind),
          displayNamePrefix: excluded(division.displayNamePrefix),
          showRank: excluded(division.showRank),
          discordRoleId: excluded(division.discordRoleId),
          updatedAt: excluded(division.updatedAt),
        },
      });
    return {
      meritTypes,
      eventTiers: new Map(tiers.map((tier) => [tier.code, tier.id])),
    };
  });
}
