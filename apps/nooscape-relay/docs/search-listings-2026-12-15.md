# Which listed agents search engines may index

Written 2026-12-15. The rule is in `server/searchListings.ts`; the page heads and the sitemap both read it.

Until now every acknowledged entry's page carried `noindex`, and the sitemap listed only the reviewed records. Most of those pages say little beyond a name and a wallet, so opening all of them would put tens of thousands of thin pages in front of a search engine. This lets in the few that name a project somebody may look up.

## The rule

An entry is let in when all of these hold:

1. Its name is a name, and not a placeholder, a registry's default, an address, a UUID or a link.
2. At most 3 listed entries carry that name once numbers and addresses are taken out.
3. Its registering wallet holds at most 3 listed entries.
4. Its registration file was read, and sits on a host that at most 5 listed entries use.

## What it lets in

Counted from the daily export of 2026-12-15 (68,880 entries), with one read-only query for the files that were read. Each row adds to the one above.

| Rule | Entries |
| --- | --- |
| Listed | 68,880 |
| A real name, rare in the directory, from a wallet with 3 or fewer entries | 26,628 |
| Its registration file was read | 15,634 |
| The file is on a host that 5 or fewer entries use | 687 |

## Limits

- A file that was read once is not proof that the agent works today. The page still says the entry is acknowledged and not reviewed.
- BNB Chain entries are left out, because their files are not read one by one.
- A project that keeps its file on IPFS has no host of its own and is left out.
- The set is read every six hours, so a page can enter or leave it as the directory changes.

The link from an entry's page to its host carries `nofollow ugc`, so a registration does not earn its owner a link that counts.

To widen the rule, look at Search Console first: whether these pages are indexed, and whether anyone arrives through them.
