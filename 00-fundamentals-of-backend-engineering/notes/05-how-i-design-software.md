# How I Design Software

**My prediction** — I click Save once. The server commits a new book, then the connection dies before I get the ID. What's my first question before adding retries?

<details><summary>Check my reasoning</summary>

How will the server recognize this particular save if I send it twice? One design gives each intended save a stable key scoped to my account. The server records the key and result with the write. Repeating that operation can return the original ID. A different payload under that key needs a defined conflict response.

</details>

I draw the failure between `books.push` and the reply in [lab 02](../code/02-http-routing/server.js). The demo has no durable key store. I sketch what happens if two identical attempts arrive at once, then put a uniqueness constraint where both attempts meet.

---

## 1. The core argument

Hussein's article starts with a confession: he tried every popular design method, and each one was incomplete.

| Method | What it gives you | What it misses |
|---|---|---|
| **Code-first** | Working prototype | You get lost later; hard to answer "what does the system do?" |
| **Diagram-first** | A picture of components | Too high-level (marketing brochure) or too detailed (spaghetti) |
| **PowerPoint-first** | Good for meetings | Bullet points hide nuance; questions go unanswered |
| **Writing-first** | Full reasoning, edge cases, trade-offs | Slow; documents go stale |

His conclusion: **write the design down**. Diagrams come *last*, as a summary of the writing — not as a replacement for it.

> "The real way to design software is to spec it out all in writing." — Seth Godin, quoted in the article

---

## 2. The workflow

```mermaid
flowchart TD
    A["1. Workflow document<br/>How users use the software<br/>(non-technical)"] --> B["2. Design overview<br/>Technical representation<br/>(no diagrams yet)"]
    B --> C["3. Component design docs<br/>Deep dive per component<br/>(interfaces, data, limits)"]
    C --> D["4. Design overview diagram<br/>Boxes + arrows<br/>(last step)"]
    D --> E["Review with stakeholders"]
    E --> F["Build / iterate"]
    F --> A
```

### Step 1 — Workflow document

- Write every use case in detail. Leave nothing out.
- State the obvious; it surfaces hidden assumptions.
- Describe UI/UX at a high level so **non-technical stakeholders** can read it.
- The goal: agree on **what the software is for** before arguing about how to build it.
- Output: a list of questions for stakeholders, and an agreed **minimum shippable** workflow.

### Step 2 — Design overview

- Translate the workflow into technical terms.
- Cover UI, frontend, backend, protocols, databases, queues, caches.
- Explain **how components interact**, and link each technical choice back to a workflow need.
- Include non-functional concerns that have no direct user input: health checks, async jobs, retries, observability.
- **No diagrams yet.** Prose forces you to confront gaps.
- Treat it like an RFC: send it to technical stakeholders for comments.

### Step 3 — Component design

For each component that deserves its own document:

- What is it?
- What does it interface with?
- What does it compute?
- What does it store and emit?
- What are its limits, failure modes, and security considerations?
- What does "correct" look like?

Write it as if the reader is about to read the source code. Some components grow into their own projects.

### Step 4 — Design overview diagram

- Only now draw the boxes and arrows.
- Simple blocks, arrows, and labels — Google Slides is enough.
- One overview diagram, plus one per complex component.
- The diagram is an **index** into the documents, not the source of truth.

---

## 3. Document map

```mermaid
flowchart LR
    W["Workflow doc<br/>(product, support, sales)"] --> O["Design overview<br/>(engineering, ops)"]
    O --> C1["Component A doc<br/>(owner: backend)"]
    O --> C2["Component B doc<br/>(owner: data)"]
    O --> C3["Component C doc<br/>(owner: platform)"]
    O --> D["Overview diagram<br/>(everyone)"]
```

Each audience gets the document it needs. The workflow doc is for product; the design overview is for engineers; component docs are for implementers.

---

## 4. Why writing works

- **Writing is sequential.** You can't hand-wave a gap when the next sentence depends on it.
- **It scales asynchronously.** Reviewers read on their own time; meetings don't scale.
- **It preserves decisions.** Six months later, "why did we choose HTTP/2 here?" has an answer.
- **It exposes scope creep.** If a feature doesn't trace back to a workflow, question it.
- **It improves diagrams.** The diagram becomes a legend for the document, not a work of art.

### Writing environment

- Block **2–3 hours** of uninterrupted time.
- No meetings, email, or notifications.
- Full-screen, dark mode, minimal editor (Vim, WriteMonkey, Focus).
- One document per idea; don't mix the workflow and the component design.

---

## 5. Templates

### Workflow document

```markdown
# Workflow: <name>

## Actors
- Customer
- Support agent
- Billing service

## Preconditions
- User is signed in
- Payment method exists

## Happy path
1. User clicks ...
2. System validates ...
3. ...

## Edge cases
- Payment fails
- User retries
- Session expires

## Non-functional expectations
- p95 latency < 300 ms
- Must survive one AZ failure

## Open questions
- ...
```

### Design overview

```markdown
# Design: <system>

## Goal
## Non-goals
## Workflow references
## Components
## Protocols and contracts
## Data model
## Scaling and capacity
## Failure modes
## Security
## Observability
## Rollout plan
## Open questions
```

### Component design

```markdown
# Component: <name>

## Responsibility
## Interface (API / events)
## Inputs and outputs
## Data ownership
## Limits and quotas
## Failure behavior
## Security considerations
## Metrics and alerts
```

### ADR (Architecture Decision Record)

```markdown
# ADR-001: Use HTTP/2 between gateway and services

## Status
Accepted

## Context
...

## Decision
...

## Consequences
Positive / negative / follow-ups
```

---

## 6. Limitations (from the article)

| Limitation | Mitigation |
|---|---|
| Writing takes time | Reuse templates; write once per component, not per meeting |
| Docs go stale | Assign an owner; update the doc in the same PR as the code |
| Ownership disappears when people leave | Store docs in the repo; make them part of onboarding |
| Hard to present to people who didn't read | Make a short slide deck *from* the docs; keep the docs as the source |
| Over-documentation | Write only what answers a real question; delete dead docs |

> The article is honest: nothing is free. The documents are an investment that pays back when you return to the system months later.

---

## 7. How this connects to the course

The course is full of examples of **design decisions backed by first principles**:

- Why HTTP/2 multiplexing instead of more TCP connections? → the *Multiplexing vs Demultiplexing* lecture
- Why a sidecar proxy? → the *Sidecar Pattern* lecture
- Why L4 vs L7? → the *Layer 4 vs Layer 7 Load Balancers* lecture
- Why graceful shutdown? → [HTTP Graceful Connection Shutdown](14-http-graceful-shutdown.md)

Design docs are where those "why" answers live.

---

## 8. Further reading

- Original article: *How I design software* (course material)
- C4 model for architecture diagrams: <https://c4model.com/>
- Architecture Decision Records: <https://adr.github.io/>
- Design Docs at Google: <https://www.industrialempathy.com/posts/design-docs-at-google/>
- System Design Primer: <https://github.com/donnemartin/system-design-primer>
- Awesome Scalability: <https://github.com/binhnguyennus/awesome-scalability>
- The Architecture of Open Source Applications: <https://aosabook.org/en/>
- Designing Data-Intensive Applications: <https://dataintensive.net/>
- RFC 2119 — requirement keywords (MUST/SHOULD/MAY): <https://www.rfc-editor.org/rfc/rfc2119>
