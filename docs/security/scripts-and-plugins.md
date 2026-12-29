# Security model of scripts and plugins

onEHR can be extended in two ways, and they are trusted to a very different degree.

| | Form script | Plugin |
| --- | --- | --- |
| Written by | Whoever may design forms (`form.design`, administrators) | Developers |
| Runs in | The browser of the person filling in the form, in a separate worker | The server process |
| Can reach | The values of its own form and the operations the form was given | Everything the server can reach, patient data included |
| Limited by | Isolation, enforced | Review before installation, not enforced at run time |
| If you do not trust the author | Read the script; the damage is limited to the form | **Do not install it** |

## Form scripts

A script calculates values, shows and hides fields and checks input. It arrives with the form, also with a form package from
somebody else, so onEHR treats it as foreign code.

**When it is saved.** The server compiles the TypeScript and refuses the script if it

- is longer than 200,000 characters,
- imports anything but `@formbuilder/runtime`,
- names a global such as `window`, `document`, `fetch`, `XMLHttpRequest`, `WebSocket`, `eval`, `Function`, `localStorage` or
  `postMessage`.

This check gives early and readable errors. It is not the barrier, the following two are.

**When it runs.** The script runs in a web worker of its own.

- Before its first line, the network, storage, further workers and every way to build code from text are removed from the
  worker, including the detour through `constructor`
  ([scriptLockdown.ts](../../apps/web/src/scripting/runtime/scriptLockdown.ts)).
- The worker has its own Content Security Policy, `default-src 'none'; script-src 'self' blob:`. Even code that got past the
  first barrier has no way to the network.
- It has no access to the page, the session cookie or other forms. It sees the values of its form and the
  identifiers of patient and session, and talks to onEHR through messages only.
- A script that does not answer within five seconds is stopped, and the form reports it.

**The server never runs a form script.** For the same reason, a script is not a safeguard: its checks help the person who
enters data. Rules that must hold for everyone belong into the template, which the server and EHRbase check, or into a plugin.

**Calls to the server.** `api.call()` is the only way out. The server accepts a call only if

- the person is signed in and may fill in forms,
- the operation exists and is on the list of allowed operations of this form,
- input and result match the schema of the operation,
- there were no more than 60 calls per minute for the same person, form and operation.

The browser names the open form session and nothing else about the case. The server checks that the session belongs to the
person and takes form, patient and EHR from what is stored. A script therefore cannot ask about another patient:
`patient.get` has no input and returns the patient of the open form. In a preview there is no session and no patient.

A call ends after 10 seconds by default and 30 seconds at most. For authors of an operation: it runs on the server. `data` is
what the script sent and proves no right. `patientId`, `sessionId` and `metadata` come from the server.

## Plugins

**A plugin is server code.** Node.js offers no reliable isolation within one process, and onEHR does not pretend otherwise. The
permissions a plugin names are a declaration for the person who reviews it. They are not a technical limit.

What onEHR does instead is control what gets in:

- Only administrators (`plugin.configure`) can approve, install and switch on plugins.
- The store shows the source code, the permissions, the dependencies and the required services **before** any code runs.
- Only an approved plugin can be installed, and exactly as approved: the server compares the checksum and translates the
  source itself.
- Nothing is downloaded. There is no `npm install`; missing libraries stop the installation.
- A plugin whose code asks for more than its `package.json` names is not activated.
- Installing, removing and switching on or off are recorded in the audit log. If the entry cannot be written, the plugin is not
  installed or stays off. Changed settings are recorded by name, never by value.

**A page of its own** that a plugin draws runs in a sandboxed frame without an origin: no access to onEHR, the session or the
network. This protects the interface from the page, not the server from the plugin.

### Before you install a plugin

1. Read the source in the store, above all what it sends to other systems.
2. Compare the permissions with what the plugin is supposed to do. `records:read` covers the submitted documents of all patients.
3. Check which services it needs and who runs them.
4. Try it on a test system with invented patients.

## Form packages

A package can bring forms, templates, queries, widgets, code lists and scripts, but never a plugin or a connection. The import
shows what will be created, compares the checksums and creates drafts only. A person publishes them.

## Reporting a vulnerability

Please do not describe it in a public issue. Open an issue that only asks for a contact, without any details.
