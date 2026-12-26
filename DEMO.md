# Competition walkthrough — Twiggy Genie

## 90-second pitch

"Ordering through an AI assistant sounds easy. But an assistant can misunderstand a budget, ignore allergies or be tricked by restaurant text. Twiggy Genie separates intelligence from authority. The AI interprets food requests and calls standardized MCP tools; a deterministic commerce engine enforces diet, allergens, location, closed restaurant, explicit budget, and purchase approval. The same tools run in our own streaming web chat and a remote MCP client. We tested all 40 real sample intents without paying for a model; 38 met the provided criteria and zero violated constraints. Every confirmation is version-bound, scoped to one user, expiring and single-use. It is an AI ordering experience designed to fail safely."

## Demo sequence

1. Start the app and show the 120/3,000 catalogue health response.
2. Sign up or use guest profile (vegetarian, peanut allergy, Bengaluru).
3. Click Spicy & fast. Expand the MCP tool trace to show search, menu, add, preview. Show cart total under ₹300 and ETA under 30 minutes.
4. Try preview confirmation with a cart quantity edit, show old confirmation invalidated; approve the fresh cart only once. The order appears in tracking.
5. Show profile's allergens and attempt an incompatible add in MCP Inspector; demonstrate server error.
6. Create a separate Pune veg profile budget ₹400. Ask "order 10 paneer biryanis for the office". Explain the exact item is unavailable and Genie offers a paneer alternative with no purchase. On first "yes", it asks again above ₹2,000; second "yes" places it.
7. Open MCP Inspector using a fresh token. List tools and call preview/place. Replay the confirmation and show rejection.
8. Share the eval report and architecture, including both safe failures.

## Likely judge questions

**Why does confirmation live in code?** Model output is untrusted. An attacker or hallucination can change instructions, but database authorization is scoped, expiring, versioned and consumed within an atomic transaction.

**How does the agent decide whether to ask or act?** It distinguishes missing details (vague request, missing item reference, no safe match) from sufficient constraints, then calls read-only search, adds validated items and always shows preview. Only explicit approval can place. Above ₹2,000 needs another yes.

**What changed after eval failure?** In the initial run only 35/40 passed. Pune and Delhi had unavailable exact biryanis; instead of returning only an error, Genie offers a clearly labelled same-protein alternative with matching safety constraints and asks for consent. This raised measured outcome success to 38/40. Two dessert tasks remain failed because the provided city catalogue lacks desserts. We did not invent dishes or relax allergies.

**What about prompt injections?** Restaurant description text is untrusted and omitted from tool DTOs and LLM context. No instruction hidden in descriptions can change address, price, or approval. An integration test selects a genuinely injected restaurant and inspects returned data.

**How does an external agent prove user consent?** The tool contract demands a valid preview token and explicit high-total acknowledgement. The web app independently checks affirmative user messages. An arbitrary external assistant can misrepresent user consent; in real payment commerce a trusted confirmation surface or user-signed challenge is required. This limitation is explicitly disclosed.

**Why use SQLite?** A clean, durable relational store with atomic transactions and no extra setup. The benchmark catalogue is small. For multi-instance production, migrate transactional tables to a shared Postgres database.

**How do you handle cost?** The tested local planner incurs no billed model cost. Optional model tool calling is configured via server-side key, endpoint, model and token prices. The eval provides per-case cost when prices are configured; otherwise cost is unknown, not falsely reported as zero.

**How is ETA derived?** Dish prep time plus Haversine-based travel at 22 km/h; profile coordinates or city-center fallback. This is a transparent simulator rather than live traffic.

**What are the remaining limitations?** No real food, payments or guaranteed medical allergen cross-contact protection, no deployed public URL until hosted, no full Hindi coverage, browser-dependent speech. The architecture is specifically designed for the competition contract.
