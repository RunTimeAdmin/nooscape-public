import { describe, expect, it } from "vitest";
import { REGISTRATION_FILE_CAVEAT, registrationFileLine, type RegistrationFile } from "./registrationFileText";

const W1 = "0x1111111111111111111111111111111111111111";
const W2 = "0x2222222222222222222222222222222222222222";
const read = (over: Partial<RegistrationFile> = {}): RegistrationFile => ({
  present: false,
  file_status: "read",
  names_other_agent: false,
  other_agent_ids: [],
  unfilled_id: false,
  file_wallets: [],
  wallets_not_held: null,
  registry_wallet: null,
  file_read_at: "2026-12-10T01:00:00.000Z",
  registry_read_at: null,
  ...over,
});

describe("the agent page's registration file line", () => {
  it("says which other agent the file names, dated, with the caveat", () => {
    expect(registrationFileLine(read({ present: true, names_other_agent: true, other_agent_ids: ["9967"] }), "10 Dec 2026", "")).toBe(
      `Its registration file, read 10 Dec 2026, gives agent id 9967 for this registry, and not this agent's. ${REGISTRATION_FILE_CAVEAT}`
    );
    expect(registrationFileLine(read({ present: true, names_other_agent: true, other_agent_ids: ["1", "2"] }), "d", "")).toContain("gives agent ids 1, 2 for this registry");
  });

  it("says when the file names a wallet the registry does not hold, or holds, or was not read", () => {
    const held = { file_wallets: [W1], registry_read_at: "2026-12-10T01:00:05.000Z" };
    expect(registrationFileLine(read({ ...held, present: true, wallets_not_held: true, registry_wallet: W2 }), "d1", "d2")).toBe(
      `Its registration file, read d1, gives no other agent's id for this registry. It names wallet ${W1}, and the registry held ${W2} for the agent when read d2. ${REGISTRATION_FILE_CAVEAT}`
    );
    expect(registrationFileLine(read({ ...held, present: true, wallets_not_held: true }), "d1", "d2")).toContain("the registry held no wallet for the agent");
    expect(registrationFileLine(read({ ...held, wallets_not_held: false, registry_wallet: W1 }), "d1", "d2")).toBe(
      `Its registration file, read d1, gives no other agent's id for this registry. It names wallet ${W1}, which the registry held when read d2.`
    );
    expect(registrationFileLine(read({ file_wallets: [W1] }), "d1", "")).toContain("the registry's wallet was not read.");
  });

  it("says an unfilled id plainly, and gives no line before the file is read", () => {
    expect(registrationFileLine(read({ unfilled_id: true }), "d", "")).toBe("Its registration file, read d, names this registry but leaves the agent id empty.");
    for (const file_status of ["not_read", "failed", "gone", "not_registration", "not_measured"]) expect(registrationFileLine(read({ file_status }), "d", ""), file_status).toBeNull();
  });
});
