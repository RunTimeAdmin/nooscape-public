/**
 * The agent page's line on what the agent's registration file claims, beside its registry (docs/approvals/2026-12-09-registration-claims.md,
 * stage 3): the same facts as the registration_file flag of /check, in the same words. Pure, so the words can be tested without a browser:
 * the page passes in the dates already formatted for the viewer. The line is shown only once the file has been read.
 */

/** The part of the server's flag the line needs. */
export type RegistrationFile = {
  present: boolean | null;
  file_status: string;
  names_other_agent: boolean | null;
  other_agent_ids: string[];
  unfilled_id: boolean | null;
  file_wallets: string[];
  wallets_not_held: boolean | null;
  registry_wallet: string | null;
  file_read_at: string | null;
  registry_read_at: string | null;
};

export const REGISTRATION_FILE_TITLE = "Registration file";
export const REGISTRATION_FILE_CAVEAT = "A copied file, an unfinished template and one service registered twice look the same here, so it is not a verdict.";

const list = (items: string[]) => items.join(", ");

/** The line for one entry, or null when there is none to show. `when` and `registryWhen` are the two read dates as the page formats them. */
export function registrationFileLine(file: RegistrationFile, when: string, registryWhen: string): string | null {
  if (file.file_status !== "read" || !file.file_read_at) return null;
  const ids = file.other_agent_ids;
  let line = `Its registration file, read ${when}, `;
  if (file.names_other_agent) line += `gives agent ${ids.length === 1 ? "id" : "ids"} ${list(ids)} for this registry, and not this agent's.`;
  else if (file.unfilled_id) line += "names this registry but leaves the agent id empty.";
  else line += "gives no other agent's id for this registry.";
  const wallets = `${file.file_wallets.length === 1 ? "wallet" : "wallets"} ${list(file.file_wallets)}`;
  if (file.wallets_not_held === true) line += ` It names ${wallets}, and the registry held ${file.registry_wallet ?? "no wallet"} for the agent when read ${registryWhen}.`;
  else if (file.wallets_not_held === false) line += ` It names ${wallets}, which the registry held when read ${registryWhen}.`;
  else if (file.file_wallets.length > 0) line += ` It names ${wallets}; the registry's wallet was not read.`;
  return file.present ? `${line} ${REGISTRATION_FILE_CAVEAT}` : line;
}
