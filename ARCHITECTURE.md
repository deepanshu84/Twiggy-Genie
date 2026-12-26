# Architecture — Twiggy Genie

## Overview

```mermaid
flowchart LR
    U[User] --> W[Genie Web UI]
    U2[External AI assistant] --> H[Authenticated /mcp Streamable HTTP]
    W --> A[Server SSE chat orchestrator]
    A --> P[Local parser / optional LLM intent tool]
    A --> C[Official SDK in-memory MCP client]
    C --> M[MCP tool contract]
    H --> M
    M --> S[Commerce policy service]
    W --> R[Authenticated REST Commerce API]
    R --> S
    S --> D[(SQLite users, carts, sessions, confirmations, orders)]
    S --> K[Read-only competition catalog, 120 restaurants, 3000 dishes]
    S --> T[Virtual lifecycle simulator]
    T --> L[Authenticated tracking SSE]
    L --> W
```

The core principle: **authorization and transactional safety must be independent of model correctness.** The model's job is interpreting intent, never minting authority. The web agent and remote clients call one typed tool registry, so the guardrails cannot drift between delivery channels.

## Files

- `src/commerce.js`: persistent SQLite data model and authoritative policy, read-only JSON catalogue, search, distance/ETA, order lifecycle.
- `src/mcp.js`: eight tools, typed input/output, official SDK server, local SDK client.
- `src/agent.js`: planner and orchestration, multi-turn state, tool trace, approval and high-value gates.
- `src/server.js`: Express routes, auth, Streamable HTTP and SSE.
- `public/`: responsive, accessible, streaming web interface, account/profile/cart/order dialogs and voice.
- `tests/`: security and actual HTTP SDK connection tests.
- `scripts/eval.js`: full 40-case end-to-end reproducible evaluator.
- `evals/latest.json`: per-case measured outcome (not invented data).

## Data model and isolation

```mermaid
erDiagram
  USERS ||--o{ SESSIONS : has
  USERS ||--|| CARTS : owns
  USERS ||--o{ CART_ITEMS : owns
  USERS ||--o{ CONFIRMATIONS : previews
  USERS ||--o{ ORDERS : owns
  USERS ||--o| CHAT_STATE : has
```

Users have a profile version. CARTS has a cart version and optional hard explicit max_total. CART_ITEMS is keyed on (user_id, dish_id). Each confirmation stores user ID, cart version, profile version, exact total, expiry and consumed flag. Orders hold an immutable purchase snapshot; the status is derived from server time and cancellation flag. All user-owned SQL accesses include the authenticated ID. SQL statements use parameters.

Restaurants and dishes are immutable maps seeded from original competition JSON. Restaurant descriptions are never projected to model/tool output. Dish fields are schema validated; spice range widened to 0–5 based on actual data.

## Safe transaction

```mermaid
sequenceDiagram
  participant U as Human
  participant A as Genie or MCP assistant
  participant M as MCP server
  participant D as Commerce + SQLite
  U->>A: Food request
  A->>M: Search and add filtered dish
  M->>D: Validate saved profile, location, cap
  D-->>A: Versioned cart
  A->>M: preview_order
  M->>D: Transaction: validate, issue expiring confirmation
  D-->>A: Exact total + confirmation_id
  A-->>U: Show cart and ask approval
  U->>A: Explicit yes
  opt Total above ₹2,000
    A-->>U: Second high-value question
    U->>A: Explicit second yes
  end
  A->>M: place_order(confirmation_id, high-total ack)
  M->>D: Transaction: identity, versions, expiry, total, eligibility, consume
  D-->>A: PLACED / reject
  A-->>U: Order ID and tracking
```

The confirmation lives in code because natural language alone cannot guarantee safe irreversible actions. Any edit changes the cart version, invalidating the prior authorization. A new preview supersedes the old one. The confirmation is single use, expires in five minutes, and is bound to the same authenticated profile. Two simultaneous placement attempts cannot consume it twice because SQLite uses an immediate transaction. External MCP client must truthfully attest human approval; production real-money commerce should require an independent trusted confirmation UI.

## Planner: ask vs act

1. Retrieve current cart through MCP.
2. Classify action: find, edit quantity, swap, remove, track, cancel, view, usual, or clarify. If configured, LLM invokes a typed structured-intent function. Local parsing is a functional default and fallback.
3. Ask one concise clarification if the request is vague or the referenced cart item doesn't exist; never invent a dish.
4. Rank candidates by rating, ETA and price, only after all hard filters. Search exact name/cuisine first. If exact protein-specific dish is unavailable, propose a clearly labelled same-protein alternative while preserving hard constraints. No catalogue match means no purchase.
5. Add through MCP, preview via MCP. A strict, explicit positive response matching the server's pending preview state is the only chat path to placement. User's new instructions reset pending approval. Changes require a new preview.
6. Repeat approval for high-value carts. Track after placement using SSE.

User-level safety restrictions are sticky and checked by code. Session-level explicit constraints are propagated across follow-up edits. Budget cap is persisted on the cart. Default budget is preference (not a hard cap), and above-default orders visibly warn.

## Deployment boundary

Single Node process can hold SQLite catalogs and synchronous database with WAL. The order status simulator is deterministic by elapsed time: PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED, every 12 seconds by default. Cancellation only before out-for-delivery. This ensures restart-safe progress without background timers. SSE tracking queries with user auth every 2 seconds.

No model credentials are necessary locally. Real model integration uses a configurable OpenAI-compatible tool-calling endpoint. The code does not bill users or silently use an API key. Real production would require geographically accurate routing, merchant inventory/opening-hours synchronization, payment authorization, rate limits tailored per client, access controls for group orders, and structured ingredient/cross-contact certification.
