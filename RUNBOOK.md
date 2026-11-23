# Runbook: Broadband fulfilment at the portfolio level

## What it shows

A customer's portfolio takes every order, and each product line runs a route from the product catalogue. Along the way:

1. A second order (an upgrade before activation, a partial cancellation) changes the steps of a line already in flight, and races its activation.
2. Routes change while lines are running: lines stay on their version, or move at their next gate.
3. A downstream system fails halfway, and lines wait days at gates across Worker restarts.

The full story is in [docs/story.md](docs/story.md).

## Open the demo

Open the demo from its entry in the demo catalog. The hosted console is public: anyone with the link can use it without signing in.

- **Your browser has a sandbox of its own.** A cookie gives each browser its own customers, product routes and simulated downstream systems. Nobody else sees your customers, and nobody else's Failing switch, route version or **Reset sandbox** reaches yours. A second browser, or a private window, starts with an empty sandbox. Each customer's Workflows close by themselves 24 hours after its first order.
- **The Temporal UI.** The console's **Open … in Temporal UI** links open the demo's public, read-only Temporal UI. It shows every visitor's Workflows in the demo's namespace; yours carry your sandbox key in their IDs (`portfolio-<key>-ACC-…`, `line-<key>-ORD-…`).
- **Beat 7 needs a crashable environment.** Stopping the Worker is done from the catalog: create a crashable environment from the demo's catalog entry (it needs sign-in), and use its **Crash workers** and **Scale down workers** controls. It's your own copy of the demo, on its own Temporal dev server, so you can run the whole walkthrough there.

1. Open the console, and open **Downstream systems** in the header.
2. If your sandbox has customers from a rehearsal, click **Reset sandbox**. This also puts every route back to v1.

A healthy start: the console says "Live · updated" with the current time, **Downstream systems** shows "All healthy", and there are no customers.

![The Downstream systems drawer of a fresh sandbox: every system Healthy, no records, and the Reset the sandbox card](docs/screenshots/sandbox-drawer.png)

## The walkthrough

### 1. One order, three products

Click **New order**, keep Broadband Superfast, TV and Netflix, and click **Place order (3 products)**. The console opens the customer with the broadband line selected. All three lines reach AP within a second or two, each waiting at a different gate.

![A new customer with three product lines, each at AP and waiting at its own gate, and the broadband line's detail below](docs/screenshots/order.png)

Point at the route on the broadband line: the provider order and the hub ran in parallel in stage 1; activation is stage 2. The line is "Waiting for KIT_DELIVERED".

Say: "The order went to the customer's portfolio, which started one Workflow per product. Each product follows its own route. Nothing here is holding a thread while it waits for the hub to arrive."

Proof: **Open portfolio in Temporal UI**. The portfolio Workflow is Running, with three child Workflows, one per line.

### 2. Upgrade before activation (REVERT)

On the broadband line, click **Upgrade to Full Fibre**, keep **REVERT**, and click **Place upgrade order**.

The console switches to the new Full Fibre line, "Held until … is released". Click the old line in the table. It's at PAX: the hub is undone (a recall was booked), and the provider order is "Undoing", waiting for the provider to confirm. Click **Send CANCEL_ORDER_COMPLETED**. The old line goes to CN. Open the Full Fibre line: it has moved to AP with three parallel steps. Send **KIT_DELIVERED**, **ENGINEER_VISIT_COMPLETED** and **DATA_ACTIVATED**, and it reaches AC with "Billing since …".

Say: "The upgrade is just another order on the portfolio. The portfolio checked it against what the customer holds, then told the old line to revert. The old line undid what it had done, step by step, and only then let the upgrade go to the provider. Billing never started for the old line."

Proof: open **Downstream systems**. Portfolio rows show the old row CN and the new row AC. The provider order is `CEASE_REQUESTED`, the hub `RECALL_BOOKED`, and there's one billing subscription.

Variation: choose **PROVIDE (migrate)** instead. The old line finishes as Migrated with its row still AP, and the provider order list shows `MIGRATE_DATA_MIGRATE_VOICE from SNS-…`.

### 3. The race: activation and upgrade arrive together

- **Activation first.** Place a new order. Send **KIT_DELIVERED** and **VOICE_AND_DATA_ORDER_COMPLETED**: the line is Active and billing, and its Workflow has completed ("Provisioning is done, so this line's Workflow has completed"). Upgrade it. The old line shows "Active, being replaced" and keeps billing; nothing is cancelled at the provider. Finish the upgrade's gates: the old line gets a **Cease** card ("the service migrated … nothing is undone downstream"), goes to CE, and its billing stops.
- **Upgrade first.** Place a new order and upgrade it with REVERT. On the old line (now PAX), open **Send a different event** and click **VOICE_AND_DATA_ORDER_COMPLETED**. History shows "Logged only: VOICE_AND_DATA_ORDER_COMPLETED received in PAX: no transition, only logged".

Say: "Each line handles its messages one at a time, in the order they arrived, and once a line is live the portfolio decides what happens to it. Whichever comes first, activation or upgrade, decides the path. No locks, no status column to compare-and-swap."

Proof: in the Temporal UI, the old line's `line-…` Workflow is Completed and a `cease-…` Workflow ran after it, both children of the portfolio.

### 4. Cancel one product of an order

On the customer from beat 1, select the Netflix line and click **Cancel this line**, then **Place cancellation order**. Netflix goes AP -> PAX -> CN (the partner account is deactivated). TV carries on: send **BOX_DELIVERED** and it's Active.

Then cease a live line: on TV (now Active), click **Cease this line**, then **Place cease order**. The portfolio starts a cease Workflow: the **Cease** card shows billing stopped and the box recall, and the row goes AC -> CE. The TV line's own Workflow had already completed when it activated; the cease gets what to undo from the plan the line handed the portfolio.

Then try **Add products** with Broadband Superfast selected. The portfolio refuses it: "the customer already has Broadband Full Fibre …; raise an upgrade on it instead". Nothing is written to the Workflow's history for a refused order.

### 5. Change a route while lines are running

Place an order for a new customer with just Broadband Superfast, and leave it waiting for its hub.

Open **Product routes** -> Broadband Superfast -> **Draft a new version from v1**. Describe it ("The engineer brings the hub"), **Remove** the Send Broadband Hub step, and **Add step** in Provision: name "Engineer installs the hub", action **Book an engineer visit**, gate **ENGINEER_VISIT_COMPLETED**. Click **Add**, then **Publish v2**.

Go back to the customer's line. It's still on v1, still waiting for its hub. A new order now gets v2.

On the v1 line, the **Route version** card offers v2: "Adds Engineer installs the hub. Removes Send Broadband Hub." Tick **Undo what the removed steps already did (compensate)** and click **Move to v2 at the next gate**. The provider order stays done, the hub is recalled ("From v1: Send Broadband Hub, Undone"), and the line waits for the engineer.

Say: "The process is code: the gates, the undo, billing, the row state model. Which steps a product takes is configuration, versioned. A line reads its route once, so it's recorded in its history and a later change can't pull it out from under it. Moving a line is a deliberate operator action, with a choice about compensation."

Leave compensation unticked to show the other choice: the hub step is dropped and the kit stays where it is.

### 6. A downstream system fails mid-change

Open **Downstream systems** and set **Billing** to **Failing**. Take a line to activation (send its last gate event). The line reaches AC and shows a pink "Billing call failed. Temporal is retrying it (attempt N…)" callout with the 503. Set Billing back to **Healthy**: on the next retry it shows "Billing since …".

Say: "The line is activated and Portfolio says AC, but the customer isn't billed until billing confirms. Nothing gives up halfway and leaves the systems disagreeing."

Proof: in the Temporal UI, the line's Workflow has a pending `startBilling` Activity with its attempt count and the 503 as its last failure. (Run locally, `make logs` also shows `level=WARN msg="activity attempt failed; Temporal will retry it"` with the 503.) Set Portfolio to Failing during a cancellation for the same effect on the row moves. Use **Slow** to show calls taking three seconds.

### 7. The Worker crashes

Do this beat in a crashable environment (see [Open the demo](#open-the-demo)). Its **Scale down workers** and **Crash workers** controls stand in for `make crash-worker` and `make start-worker`, which do the same on a laptop.

With lines waiting, click **Scale down workers**. The console still shows every customer and line: it reads the memos through the Temporal service, not the Worker. Send a gate event; it's accepted, because Temporal stores the Signal. The History list keeps what the console last saw; a line you hadn't opened says its history needs a running Worker, because it comes from a Query. Scale the workers back up: within about ten seconds of the Worker starting (it bundles its Workflow code on start) the line acts on the event and its history catches up.

**Crash workers** kills the Worker mid-flight instead, and a replacement starts at once: lines carry on from where they were.

Proof: in the Temporal UI, the Event History has no repeated Activities.

## Show it in code

### Every order goes through the customer's portfolio

**When to use it:** beat 1, 2 or 4, or when someone asks what level the Workflows are at.

**Where it is:** [`fulfilment/src/workflows.ts:140`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L140) (validator) and [`fulfilment/src/workflows.ts:210`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L210) (handler); the start is in `fulfilment/src/api.ts` (`executeUpdateWithStart`).

```ts
setHandler(placeOrderUpdate, (request): PortfolioView => {
  // assign line IDs, record the order, queue the work
  work.push({ kind: 'order', order, lines });
  return view;
}, { validator: validateOrder });
```

**What you need to understand:**

- Update-With-Start starts the portfolio if the customer is new and delivers the order either way, in one call. The order ID is the Update ID, so a retried request is the same order.
- The validator runs before the Update is written to history. A refused order leaves no trace, and the console shows the reason.
- The portfolio starts each line as a Child Workflow with `parentClosePolicy: 'ABANDON'` ([`fulfilment/src/workflows.ts:302`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L302)), so a line keeps running when the portfolio [continues as new](https://docs.temporal.io/develop/typescript/continue-as-new) ([`fulfilment/src/workflows.ts:357`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L357)).
- Docs: [Message passing in TypeScript](https://docs.temporal.io/develop/typescript/message-passing), [Entity Workflows](https://docs.temporal.io/evaluate/use-cases-design-patterns#entity-workflows).

### Bounded Workflows: a line ends at AC, a cease is its own Workflow

**When to use it:** beat 3 or 4, or when someone asks how long Workflows run, or how they'd roll out new code.

**Where it is:** [`fulfilment/src/workflows.ts:656`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L656) (the line activates and completes), [`fulfilment/src/workflows.ts:617`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L617) (the undo plan it hands over), [`fulfilment/src/workflows.ts:197`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L197) (the portfolio starts a cease), [`fulfilment/src/workflows.ts:703`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L703) (`ceaseLine`)

```ts
if (activated) {
  await setRow('AC', 'ACTIVATED');
  await fulfilment.startBilling(session, { lineId, accountId, product });
  view.undo = undoPlan();          // what a cease would have to reverse
  await publish('Active and billing');
}                                 // ...and the Workflow completes
```

**What you need to understand:** only the portfolio lives for years, and it's a thin loop that continues as new. A line runs for days or weeks, and a cease until the provider confirms. Short histories, and code that's easy to roll out with [Worker Versioning](https://docs.temporal.io/worker-versioning): a line can be pinned to the version it started on without keeping old Workers running for years. The line hands the portfolio what it would need to undo (each step with the reference its system returned) in its last progress Signal; the cease works from that.

### Run a route from configuration

**When to use it:** beat 1 or 5.

**Where it is:** [`fulfilment/src/workflows.ts:638`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L638) (load), [`fulfilment/src/workflows.ts:554`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L554) (stages), [`fulfilment/src/workflows.ts:528`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L528) (a step)

```ts
route = await fulfilment.loadRoute(session, product);
// ...
for (const stage of route!.stages) {
  await Promise.all(stage.steps.map(runStep));
  if (interrupted()) break;
}
```

**What you need to understand:** the route is an Activity result, so it's recorded in the line's Event History. On replay the line gets the same route back, which is what pins it to its version. Each step's action is an Activity; its gate is a `condition` on Signals received ([`fulfilment/src/workflows.ts:543`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L543)). A route can only use actions the code knows (`routeProblems` in `fulfilment/src/domain.ts`, checked before publishing and again when loading).

### Move a running line to a new route version

**When to use it:** beat 5.

**Where it is:** [`fulfilment/src/workflows.ts:476`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L476) (the Update) and [`fulfilment/src/workflows.ts:596`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L596) (`adoptRoute`)

**What you need to understand:** the Update's validator refuses a line that isn't being provisioned. Its handler loads the version, so a missing one fails the Update. The main loop switches at its next gate: steps both versions share keep their state, new ones run, and removed ones are undone (compensate) or dropped. This is a business-level version of the route, separate from Temporal's [Worker Versioning](https://docs.temporal.io/worker-versioning), which is how the code itself would be rolled out.

### One Workflow decides each part of the race

**When to use it:** beat 3.

**Where it is:** [`fulfilment/src/workflows.ts:447`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L447) (the line) and [`fulfilment/src/workflows.ts:189`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L189) (the portfolio)

**What you need to understand:** a Workflow handles Signals one at a time. The line decides whether it activated: if the upgrade arrives first, the line cancels or migrates, and a late activation is logged without a transition. Once a line is live, the portfolio decides: when it hears ACTIVE from a line being replaced, it releases the upgrade to crossgrade the live line, and when the upgrade is live it starts the cease. Diagram 4 in [docs/how-it-works.md](docs/how-it-works.md) shows both paths.

### Retry a failing downstream system until it recovers

**When to use it:** beat 6.

**Where it is:** [`fulfilment/src/workflows.ts:59`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L59)

```ts
const fulfilment = proxyActivities<FulfilmentActivities>({
  startToCloseTimeout: '10 seconds',
  retry: { initialInterval: '1 second', backoffCoefficient: 2, maximumInterval: '10 seconds' },
});
```

**What you need to understand:** every Activity uses this policy: 1s, 2s, 4s, 8s, then every 10s, with no attempt limit, because giving up halfway would leave Portfolio, the provider and billing disagreeing. A 4xx is thrown as non-retryable in `fulfilment/src/activities.ts`. Each downstream call is safe to repeat: each system keys requests by line and step. Billing starts only after the row reaches AC ([`fulfilment/src/workflows.ts:664`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L664)). Docs: [Retry policies](https://docs.temporal.io/encyclopedia/retry-policies).

### Show state without asking the Worker, and history when it's there

**When to use it:** beat 7, or when someone asks how an app shows live status.

**Where it is:** [`fulfilment/src/workflows.ts:399`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L399) (the memo), [`fulfilment/src/workflows.ts:76`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L76) (the history Query), [`fulfilment/src/api.ts:139`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/api.ts#L139) (the API asks for history only when `rev` changes)

**What you need to understand:** each Workflow writes a small view to its memo as it changes: status, row state, step states, what it waits for, and a `rev` that changes on every write. The API reads lines with List (filtered by the `AccountId` and `Sandbox` Search Attributes) and the selected line with Describe, including pending Activity retries. The Temporal service answers these without a Worker. The history isn't in the memo, so a memo write doesn't copy the whole history into the Event History again. It comes from the `history` Query, which needs a Worker and costs an Action per call on Temporal Cloud, so the API sends it only when `rev` has moved on. `RowStatus` is a Search Attribute too, so an operator can find lines in the Temporal UI with `RowStatus="PAX"`.

### Where the demo machinery lives

The simulated systems, their Healthy/Slow/Failing switch and the seed routes are in `downstream/src/`. The Workflows and Activities don't know they're talking to a simulation; in a real system the Activities' URLs point at the real services, and callbacks arrive at an endpoint that sends the same Signal as the console's buttons ([`fulfilment/src/api.ts:343`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/api.ts#L343)): to the line while it's provisioning, or to its cease.

The browser sandboxes are demo machinery too, there so many visitors can share one hosted copy. The API gives each browser a random cookie and derives a sandbox key from it ([`fulfilment/src/api.ts:77`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/api.ts#L77)). The key goes into every Workflow ID ([`fulfilment/src/domain.ts:306`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/domain.ts#L306)), into the `Sandbox` Search Attribute the API lists by, and into a header on every downstream call, so each sandbox has its own simulated systems. A sandbox's portfolios start with a 24-hour [Workflow Execution Timeout](https://docs.temporal.io/encyclopedia/detecting-workflow-failures#workflow-execution-timeout) ([`fulfilment/src/api.ts:320`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/api.ts#L320)), and the lines and ceases they start get what is left of it ([`fulfilment/src/workflows.ts:69`](https://github.com/temporal-sa/temporal-demo-telecom-fulfillment/blob/main/fulfilment/src/workflows.ts#L69)), so an abandoned sandbox closes itself. A real fulfilment system has one portfolio per customer for years and none of this.

## Reset and tear down

- Between runs: **Downstream systems** -> **Reset sandbox** deletes your sandbox's portfolio, line and cease executions, resets its routes to v1, and clears its simulated systems. Other visitors' sandboxes are untouched.
- After the session: nothing to stop. Your sandbox's Workflows close by themselves 24 hours after each customer's first order; **Reset sandbox** removes them at once. A crashable environment is time-limited and goes away by itself.

## When something goes wrong

| Symptom | Likely cause | Fix |
|---|---|---|
| "Can't reach the fulfilment API" in the console | The API is down or still starting | Hosted: wait a minute and reload. Locally: `docker compose ps`; `make up` |
| A line says "Waiting for a Worker to load its route" | The Worker is stopped (after **Scale down workers**, or `make crash-worker` locally) | Scale the workers back up; locally `make start-worker` |
| Your customers are gone | They are more than 24 hours old (their Workflows timed out), or you opened the console in another browser or a private window, which has its own sandbox | Place a new order |
| A line says Retrying and never moves on | A downstream system is still set to Failing | **Downstream systems** -> set it to Healthy |
| The portfolio refuses an order | Intended: it conflicts with what the customer holds (a second broadband line, a second upgrade of the same line) | Read the reason; upgrade or cancel the existing line instead |
| **Move to vN** is refused | The line is no longer being provisioned, or is being cancelled | Only lines still being provisioned can move |
| A callback returns "nothing is running for …" | The line has finished (active, cancelled or migrated) and no cease is running, so nothing waits for that event | Intended; send events to lines still in progress |
| A line's History says it needs a running Worker | The Worker is down, and the API hadn't fetched that line's history before | Scale the workers back up (locally `make start-worker`); the rest of the line view keeps updating meanwhile |
| Lines fail after a code change | Running lines replay against the new Workflow code | **Reset sandbox** after changing Workflow code |

## Run it locally

Prerequisites: Docker, Docker Compose and `make`. Nothing else is installed on the host.

```sh
make up            # build and start: dev server, Worker, API, console, simulated systems
make test          # typecheck and run the Workflow tests against the dev server
make logs          # follow the Worker and API logs
make crash-worker  # kill the Worker (SIGKILL): the local Crash workers / Scale down workers
make start-worker  # bring it back
make reset         # a fresh dev server and empty simulated systems
make down          # stop everything
```

Open the console at http://localhost:8080 and the Temporal UI at http://localhost:8233. The console's nginx proxies `/api` to the API. Your browser gets a sandbox locally too, so a second browser starts empty; `make reset` clears every sandbox at once.

The variables are listed in `.env.example`; `docker-compose.yml` sets them all. The dev server is started with the `RowStatus`, `AccountId` and `Sandbox` Search Attributes registered. Nothing runs on Temporal Cloud.
