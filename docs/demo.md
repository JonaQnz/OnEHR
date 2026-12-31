# Demo

A complete OnEHR in an isolated environment: the application, its database, a real EHRbase, example forms and synthetic patients. It runs in GitHub Codespaces or on your own machine with Docker. All data is made up, and nothing leaves the environment.

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/JonaQnz/OnEHR)

## Quick start

### GitHub Codespaces

1. Choose the badge above and create the codespace. The preselected machine with 2 cores is enough.
2. Wait. The terminal shows each step, and the browser opens a waiting page as soon as the app port answers. If the browser blocks the new tab, open **Ports → OnEHR demo**.
3. On the sign-in page choose **Demo-Administration**. No password is needed.

### On your own machine

You need Docker with Compose 2 and Node.js 20 or newer. On Windows, use WSL 2.

```bash
git clone https://github.com/JonaQnz/OnEHR.git
cd OnEHR
npm run demo:start
```

`npm install` is not necessary. The demo opens at [http://localhost:3001](http://localhost:3001). If that port is taken:

```bash
ONEHR_DEMO_PORT=3100 npm run demo:start
```

VS Code offers the same container as Codespaces: **Dev Containers: Reopen in Container**.

## What to try

The page **First steps** (`/demo`) links to all of this. The interface starts in English and can be switched to German; the forms and documents of the demo are in German.

| Goal | Where |
| --- | --- |
| Look at a patient | **Patients → Anna Beispiel**, tab **Clinical cockpit** |
| Submit clinical data | **First steps → Open the admission form**, fill in one or more sections, then **Finalise all** |
| Inspect stored Compositions | Patient record, tabs **Clinical compositions** and **Versions** |
| Run your own AQL | **Functions & AQL** |
| Design a form | **Forms**: new section, or a new version of an existing one |
| Explore packages and widgets | **OnEHR Hub** and **Widgets** |

An AQL query to start with, for the last systolic pressures of all patients:

```sql
SELECT e/ehr_id/value AS ehr, o/data[at0001]/events[at0006]/time/value AS time,
       o/data[at0001]/events[at0006]/data[at0003]/items[at0004]/value/magnitude AS systolic
FROM EHR e CONTAINS COMPOSITION c CONTAINS OBSERVATION o[openEHR-EHR-OBSERVATION.blood_pressure.v2]
ORDER BY o/data[at0001]/events[at0006]/time/value DESC LIMIT 20
```

## Accounts

| Account | Rights | Sign-in |
| --- | --- | --- |
| `demo` (Demo-Administration) | everything, including design and administration | one click |
| `klinik` (Demo-Klinik) | fill in forms and read records | one click |

Both also have a random password, for example for API clients. It is created on the first start and stored in `.demo/onehr-demo.env`, which Git ignores.

**Keep the forwarded port private.** Anyone who can open the address can sign in as administrator. Codespaces forwards ports privately unless you change it, and the local demo only listens on `127.0.0.1`.

## Content

| Package | Content |
| --- | --- |
| Klinische Aufnahme | A form over several Compositions: vital signs, diagnoses, allergies, medication, laboratory, clinical assessment. Every completed section is stored as its own Composition, all of them in one Contribution. |
| Laborbefunde | Laboratory report with a repeatable table of analytes |
| Klinisches Cockpit | Patient overview made of widgets, each with its own AQL query |
| Vitalzeichen, Schmerz, Pflegeassessment, Sozialanamnese, Mobilität | Packages from the [Hub](../examples/bundles/README.md), unchanged |

| Patient | Story |
| --- | --- |
| DEMO-001 Anna Beispiel | Pneumonia. CRP and NEWS2 fall during treatment. |
| DEMO-002 Bernd Muster | Diabetes. HbA1c and weight fall over six months. |
| DEMO-003 Clara Testfall | After hip surgery: pain, Barthel index, risk of falling |
| DEMO-004 David Probe | Back pain with social history |
| DEMO-005 Eva Exempel | Heart failure. Weight falls while creatinine rises. |
| DEMO-006 Fritz Leer | No documents, for your own entries |

The 35 documents are not loaded into the database. A script fills in the forms through the same HTTP API the browser uses, and OnEHR submits them to EHRbase as 59 Compositions. Dates are relative to the day of the first start.

The sources are in `examples/demo/quellen`. After a change, `node examples/demo/quellen` writes the packages and `patienten.json` again; it needs a built API (`npm ci && npm run build:packages && npm run build --workspace=api`).

## Commands

| Command | Effect |
| --- | --- |
| `npm run demo:start` | Creates or continues the demo. Safe to repeat. |
| `npm run demo:stop` | Stops it. The data stays. |
| `npm run demo:reset` | Deletes all data and credentials and sets it up again |
| `npm run demo:status` | Shows what is running and how to get in |
| `npm run demo:seed` | Brings back demo documents that were deleted. Changed documents stay as they are. |
| `npm run demo:logs` | Shows the last output of the containers. `npm run demo:logs -- ehrbase` limits it to one. |
| `npm run demo:remove` | Deletes containers, data and credentials without starting again |
| `npm run demo:smoke` | Checks a running demo and adds a test patient. With `-- --full` it also restarts and resets it. |

| Variable | Effect |
| --- | --- |
| `ONEHR_DEMO_PORT` | Port on this machine, 3001 by default. It is remembered until the demo is removed. |
| `ONEHR_DEMO_BUILD=1` | Builds the image here instead of downloading it |
| `ONEHR_DEMO_IMAGE` | Uses a certain image |
| `ONEHR_DEMO_PROJECT` | Name of the Compose project, for a second demo next to the first |

## Architecture

```text
Browser ── forwarded port 3001 ──▶ app (OnEHR: web and API)
                                     ├──▶ db          PostgreSQL 15, forms, sessions, accounts
                                     └──▶ ehrbase     EHRbase 2.38
                                            └──▶ ehrbase-db   PostgreSQL 16, clinical data
```

- The demo uses the deployment file `compose.yaml` and adds `docker-compose.demo.yml`. There are no additional services.
- Only `app` publishes a port, on `127.0.0.1`. EHRbase and both databases are reachable inside the Compose network only.
- Web and API share one address, so the browser needs no other URL. This also works behind the forwarded address of a codespace.
- `demo:start` waits until all four health checks pass. EHRbase is healthy when its REST API answers, not when its port is open.
- What the seeding has done is recorded in the data volume of the app. A restart adds nothing, and an interrupted run continues where it stopped.
- The image is the production image without development files. It is published as `ghcr.io/jonaqnz/onehr/demo`, named after the content it is built from. If there is none for your files, it is built on the spot.

Everything specific to the demo is switched on in `docker-compose.demo.yml`. Sign-in without a password needs `APP_ENV=test` and `ONEHR_DEMO_LOGIN`; the server ignores the variable in every other environment, and `compose.yaml` does not pass it on.

## Resources

Measured in December 2026 on an Apple M series computer with the containers limited to 2 cores and Docker to 8 GB, and on a GitHub-hosted runner with 4 cores:

| | 2 fast cores | GitHub runner |
| --- | --- | --- |
| Memory, all containers | 1.0 GB | 1.1 GB |
| Data after the first start | 100 MB | 100 MB |
| First start, images already there | 40 s | 56 s |
| Restart | 12 to 19 s | 18 s |
| First start, building the image on the spot | 3 min, build with all cores | 4 min |

Most of the memory is used by EHRbase (about 500 MB) and OnEHR (420 MB). The images take 2.2 GB of disk space: OnEHR 0.84 GB, EHRbase 0.53 GB, PostgreSQL 15 0.42 GB and the database of EHRbase 0.35 GB. A slow connection makes the first start longer.

Smallest tested machine: 2 CPU cores and 8 GB of memory, which is also the smallest codespace. The running demo needs far less, so 4 GB for Docker should do if the image does not have to be built. Plan for 10 GB of free disk space, because a local build keeps its cache. EHRbase is limited to a heap of 384 MB and a container of 1 GB, OnEHR to a heap of 512 MB. That is enough for a demo, not for real operation.

## Codespaces: cost and cleanup

A codespace is billed to the person who creates it. Personal accounts include a monthly allowance; no payment method is needed to use it. As of December 2026:

| | Included, GitHub Free | Included, GitHub Pro | Beyond that |
| --- | --- | --- | --- |
| Compute | 120 core hours, 60 hours on 2 cores | 180 core hours, 90 hours on 2 cores | $0.18 per hour on 2 cores |
| Storage | 15 GB-months | 20 GB-months | $0.07 per GB-month |

See [GitHub's billing page](https://docs.github.com/en/billing/concepts/product-billing/github-codespaces) for current numbers.

- A codespace stops after 30 minutes without activity. Stopped codespaces only use storage. When you open it again, the demo starts by itself with your data.
- Codespaces are deleted after 30 days without use. To delete one earlier, open [github.com/codespaces](https://github.com/codespaces) and choose **… → Delete**.
- On your own machine, `npm run demo:remove` deletes the demo. The downloaded images stay until you remove them with `docker image rm`.

## Troubleshooting

`npm run demo:status` and `npm run demo:logs` are the first place to look.

| Problem | Solution |
| --- | --- |
| The browser did not open | Codespaces: **Ports → OnEHR demo → Open in Browser**. Locally: open the address printed at the end. |
| The page says OnEHR is starting | Wait; it reloads by itself. `npm run demo:status` shows which service is missing. |
| `Port 3001 is already in use` | `ONEHR_DEMO_PORT=3100 npm run demo:start` |
| `Docker is installed but not running` | Start Docker and run the command again. |
| `Docker inside this container does not start` | Command Palette → **Codespaces: Rebuild Container**. The message contains the reason. |
| A service does not start | The message contains its last output. If it does not explain the problem, Docker may have too little memory: allow it at least 4 GB. |
| The images cannot be downloaded | Docker Hub limits anonymous downloads. Try again later or run `docker login`. |
| The databases exist but their credentials are gone | `npm run demo:reset`. This happens when `.demo/` was deleted. |
| Anything else is broken | `npm run demo:reset` |

## Known limitations

- There is no terminology server. Fields with a catalogue search therefore do not work, and the Hub packages for admission, allergies, medication, procedures, family history, fluid intake and sleep need [additional setup](../examples/bundles/README.md).
- The forms, documents and patients of the demo are in German, whatever the language of the interface.
- The demo is for one person at a time and must not be used with real patient data. It has no backups, and its accounts are open to everyone who can reach it.
- `demo:seed` restores deleted documents, not changed ones. For the exact original state use `demo:reset`.
- After an update of the repository, `demo:start` upgrades the application and keeps your data. New demo documents are added; documents from an older version stay.
