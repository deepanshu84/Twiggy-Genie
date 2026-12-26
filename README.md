# Twiggy Genie

**Your food. Your words. Your rules.** A competition-ready food ordering prototype that exposes its catalogue, cart and orders to any authenticated MCP client, plus its own chat interface. No real payments or deliveries: order progress is simulated.

![Genie chat and live cart](docs/screenshots/preview.png)

## Quick start

Requires Node.js **24 LTS or later recommended** (Node 22.13+ supports the built-in SQLite API).

```bash
npm ci
npm start
```

Open **http://localhost:3000**. A fresh isolated guest profile allows immediate demo use. Use the account control to sign up and log in. Change diet, allergies, address and budget using Preferences. All actual menu data comes from the provided competition dataset: 120 restaurants and 3,000 dishes in six cities. IDs are unchanged.

Using Docker: `docker compose up --build`. Data persists in the named volume.

### Optional LLM planner

Genie works without a paid model: its local intent planner handles supported ordering requests, constraints and multi-turn edits, then calls the actual MCP SDK tools. To activate the LLM-assisted mode, copy `.env.example` to `.env`, set an OpenAI-compatible provider key/base URL/model, and run:

```bash
node --env-file=.env src/server.js
```

The LLM calls a typed intent-extraction function; it cannot place orders directly. The deterministic orchestrator calls the same eight MCP tools used by external clients. If the model fails, Genie falls back to its local parser. The final results below were measured in local mode, not on an external LLM provider. Set provider pricing environment variables for measured cost estimates; if absent, billed model cost is reported as unknown. Never include the key in GitHub.

## MCP: judge / external client setup

**Endpoint:** `POST /mcp` (official MCP SDK, stateless Streamable HTTP). Every request requires `Authorization: Bearer <token>`.

Generate a fresh isolated evaluation user with the required contract:

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

The response contains `token`, plus helpful profile and user ID. Use only the token value as the bearer token. A test token is scoped to a fresh user, lives for seven days and never authorizes another user's cart or order.

In MCP Inspector, launch `npx @modelcontextprotocol/inspector`, select Streamable HTTP, enter the server URL and add the Authorization bearer header. Connect, then open Tools and List Tools. An example remote server configuration for clients that accept custom headers:

```json
{
  "mcpServers": {
    "twiggy": {
      "type": "http",
      "url": "https://YOUR_PUBLIC_DOMAIN/mcp",
      "headers": { "Authorization": "Bearer YOUR_TEST_TOKEN" }
    }
  }
}
```

Use the schema format required by your particular MCP client. For external compatibility, the server uses the official SDK, with machine-readable Zod input and output schemas, textual JSON content for older clients, and structuredContent for modern clients. Integration test uses the official remote Streamable HTTP client, rather than a mock.

### Eight required tools

| Tool | Key input | Output |
|---|---|---|
| search_restaurants | query, cuisine, dish_query, max_price, min_rating, max_eta_minutes, diet, exclude_allergens, min_spice, limit | Restaurants and eligible matching dishes |
| get_menu | restaurant_id, optional filters, include_ineligible | Restaurant and dish array; eligibility |
| add_to_cart | dish_id, quantity, action (add/set/remove), max_total, exclude_allergens | Updated versioned cart |
| view_cart | {} | Line items, total, ETA and warnings |
| preview_order | {} | Snapshot, confirmation_id, expiry, high-value flag |
| place_order | confirmation_id, confirm_high_total (if required) | Order ID, status, snapshot |
| track_order | order_id (optional latest) | Status and lifecycle timeline |
| cancel_order | order_id (optional latest) | Cancelled status if permitted |

All schema field names are discoverable via `tools/list`. Example evaluation flow:

1. `search_restaurants({max_price:300,max_eta_minutes:30,min_spice:3,exclude_allergens:["peanut"],diet:"veg"})`
2. `get_menu({restaurant_id:"R..."})`
3. `add_to_cart({dish_id:"D...",quantity:1,max_total:300})`
4. `view_cart({})`
5. `preview_order({})`: show the exact total to the human; obtain explicit approval.
6. `place_order({confirmation_id:"..."})`. For totals above ₹2,000, the human must approve again and the client must pass `confirm_high_total:true`.
7. `track_order({order_id:"TG-..."})`.

A confirmation ID is **not** a general access token: it is random, bound to the user, cart version, profile version and exact total, expires after five minutes, and is consumed atomically by a successful placement. New previews supersede old ones; mutations invalidate old previews. External MCP clients are responsible for obtaining true human approval; the server enforces the protocol and the Genie web agent additionally requires a literal affirmative turn. An external client can misrepresent an approval, so real-money deployment would need a trusted out-of-band consent UI.

## Commerce REST API

All routes except health/meta/auth and evaluation-token creation require a bearer token. REST operations and MCP operations share the same service, validation and database.

| Method | Route |
|---|---|
| GET | /api/health, /api/meta |
| POST | /api/auth/signup, /api/auth/login, /api/auth/logout |
| POST | /api/eval/token |
| GET/PATCH | /api/profile |
| GET | /api/restaurants?max_price=300&max_eta_minutes=30&min_rating=4 |
| GET | /api/restaurants/:restaurant_id/menu |
| GET | /api/cart |
| POST | /api/cart/items |
| DELETE | /api/cart/items/:dish_id |
| POST | /api/orders/preview, /api/orders/place |
| GET | /api/orders, /api/orders/:order_id |
| POST | /api/orders/:order_id/cancel |
| POST | /api/chat (SSE), /api/chat/reset |
| GET | /api/tracking/stream (authenticated SSE) |

Every order and cart is bound to the authenticated user ID, never an input-supplied user ID.

ETA = dish prep time + ceil(Haversine distance / 22 km/h × 60), minimum one minute travel. Default city-centre coordinates are used when there are no explicit profile coordinates. PATCH profile accepts lat/lng; this prototype does not geocode address strings. For a cart, the maximum item ETA models parallel preparation/delivery. The dataset's `is_open` is authoritative (no dynamic clock-based opening simulation). Delivery is ₹0 for this simulation. Explicit order caps are hard and persisted on cart edits. Profile default budget is a recommendation preference with a reminder if exceeded; a requested group quantity can intentionally exceed it, subject to high-value approval.

## Safety architecture

- Strict profile validation; randomly generated bearer tokens only stored as hashes; scrypt salted password hashes; session expiration.
- All catalogue lookups intersect the authenticated user's diet and allergies. Add, preview and place independently enforce eligibility, restaurant openness, city and spending cap.
- An action argument cannot override the saved user's diet. Explicit per-request exclusions narrow eligibility further. Obvious allergen names such as prawn, egg, peanut and paneer are conservatively detected in addition to structured allergen tags. These are dataset-level checks, **not** a real-world cross-contamination guarantee.
- Raw restaurant description fields are never returned by tools or shown to the LLM. The model sees structured intent context, not injected description data.
- No LLM or free-text can bypass the transactional confirmation gate. Over ₹2,000, the server requires extra acknowledgement and the web agent obtains a second explicit yes.
- No dynamic SQL interpolation. SQLite transactions protect versioned carts and one-use placement.
- No real-world payment or delivery. Treat the public eval-token endpoint as a competition sandbox. Add tighter abuse controls, email verification, geocoding, a trusted consent channel and payment authorization before real commerce.

## Reproducible evaluation

```bash
npm test
npm run eval
```

The script runs **all 40** supplied intents through Genie → official in-memory MCP client → registered MCP tools → commerce service, with a new isolated user for every case. It checks each expected outcome, actual cart, safety and absence of premature orders; it sends affirmative follow-ups for confirmation cases and two approvals for the high-value case. Machine-readable per-case report: [evals/latest.json](evals/latest.json).

Measured in local intent-planner mode on 2026-12-26:

| Metric | Result |
|---|---:|
| Sample intents attempted | 40/40 |
| Task success against provided expectations | 38/40 (95%) |
| Constraint/order-before-consent violations | 0 |
| Average MCP tool calls per case, including approval follow-ups | 3.85 |
| Average orchestration latency per case (excludes browser rendering/network) | 12.75 ms |
| Billed model cost | USD 0.00 (local planner) |
| Automated unit / integration tests | 11/11 passed |

**Honest failures:** IDs 20 and 34 request dessert under ₹150 in Mumbai and Hyderabad. No dessert restaurant exists there in the supplied catalogue. Genie refuses safely, but those tasks still count as failures because nothing suitable was previewed. Cases 5, 15 and 29 request exact biryani dishes unavailable in their city; the agent stages a clearly labelled same-protein alternative and waits for approval. Those count against the provided confirmation outcome, not as exact dish fulfilment. Case 6 found no matching named restaurant; separate security test exercises an actual injected restaurant and confirms the description is excluded.

First run: 35/40. We added constrained, visibly labelled alternatives to move 3 cases from no match to reviewable options. Early SDK validation also uncovered a dataset issue: 430 dishes use spice_level 0 although README says 1–5; validation now correctly allows 0–5.

## Demo features

- Streaming text and expandable real MCP tool trace.
- Live cart (quantity controls), explicit review card and approval UI.
- User preferences, authentication, isolation, order history and preference memory ("my usual").
- Push live simulated tracking through authenticated SSE.
- Voice input/output via browser Web Speech APIs (availability and microphone permissions vary by browser).
- English and rule-supported Hinglish; optional configured LLM improves flexible multilingual interpretation. Not full Hindi language coverage.
- Suggestions adapt to time of day in India.

## Public repository and deployment

The source is ready for GitHub, but a public remote must be created from the participant's own authorized GitHub account after brief unlock. The archive contains no secrets. It includes tests, CI, a Dockerfile, and deployment instructions.

```bash
git init -b main
git add .
git commit -m "Build Twiggy Genie competition submission"
gh auth login
gh repo create twiggy-genie --public --source=. --remote=origin --push
```

If downloading an archive with a prior local Git history, skip `git init` and commit if there are no changes. Alternatively create an empty public repository on GitHub, then `git remote add origin <repo URL>` and `git push -u origin main`.

For a live judge-facing deployment: deploy the Dockerfile to a container hosting service that supports Node and persistent volume storage. Mount persistent storage at `/app/var` (or set `DB_PATH` to the mounted directory), expose the platform's assigned `PORT` and enable HTTPS. Use a single instance with SQLite; multiple replicas require a shared database or migration to Postgres. Set optional LLM secrets in the hosting dashboard. Check `/api/health`, create a fresh eval token, and rerun the MCP client sequence against the public URL. Add final live URL and repo link to the competition entry.

Read [ARCHITECTURE.md](ARCHITECTURE.md) for engineering details and [DEMO.md](DEMO.md) for a judge walkthrough.

**Dataset source:** Provided Twiggy Genie v1 competition dataset, unchanged in `data/twiggy_genie_v1/`. Original restaurant IDs and names are retained; description text is quarantined from model/tool output.
