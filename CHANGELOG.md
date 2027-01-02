# Changelog

## Unreleased

- **Release check,** in the *Code* group, or *In a release?* on a story in *Story changes*: type a story's number and choose a release branch to see whether all
  of it is in there. Commits that were cherry-picked, squashed or undone again are recognised, and where one was picked with changes you see which lines differ.
  For the missing ones it lists the Liquibase changesets and the settings they need, and points out a setting that has no value in any file. Secrets are compared
  but not shown. Your branches are never changed: *Copy the cherry-pick command* is there for you to run. Works without a project.
- **Check permissions,** on the *Database* page: what a role, such as your service's login, may do with each table, view and sequence, side by side for two to
  eight Postgres connections. What it lacks in one and has in another stands out, and so does a sequence it can't use although it inserts into the table.
  Click a row to see why it matters and copy the `GRANT` that would fix it. Nothing is ever granted or changed, and no rows are read. Works without a project.
- **Setup as JSON** shows and changes schema comparisons too, which it left out.
- **Job schedules,** a new page under *Data*: see when AWS next starts each job, in your own time zone. It warns when a run that is going now will probably
  overlap the next start, going by how long the job usually takes. A pipeline script that submits AWS Batch jobs says so in its question when AWS starts the same
  job soon, and a preflight check can have a rule for it, which warns unless you let it block. "Soon" is 60 minutes until you change it, on the page or as
  `closeMinutes` in `api-client.json`. AWS is only read. Your role needs `scheduler:ListSchedules`, `scheduler:GetSchedule`, `events:ListRules`,
  `events:ListTargetsByRule` and `batch:ListJobs`; the page names the one that is missing and has a policy to copy. Works without a project.
- **More in `api-client.json` and *Setup as JSON*:** QA test plans, the folder of meeting notes, test coverage commands, what a recorded meeting takes, the order of
  the Projects page, documents in the Swagger viewer, epics of stories, how you sign in to AWS, and the connection a note's queries run on.
- **Encoded messages are about five times quicker and survive a room.** *Play Text as Sound* now uses a new *fast* speed: about two and a half seconds for a
  sentence instead of 13, made for a speaker and a microphone with echoes and noise between them. Both computers need this version, or a desktop app that has it. The
  older speeds are still there for `audiomodem.py`, and everything is still decoded, whatever its speed.
- **Fixed:** the Claude chat's microphone gave made-up words when it couldn't read an encoded message, because Whisper was asked to write down the tones. It now
  says that the message couldn't be read.
- **Fixed:** *Setup as JSON* and Claude's proposed changes failed for a pipeline with an *AWS Batch job* step.

## 0.8.0

- **Setup as JSON,** in the *Project* menu and under *Settings*: see everything that is set for the app, a project or no project as one text, and change it
  there. Names and values are suggested while you type. *Review changes…* lists what your edits add, change and remove; untick what you don't want, and *Undo*
  takes it all back. What you take out of the text is removed. Passwords, tokens and secret values stay out of it.
- **`api-client.json` covers more:** schedules, alerts, the dashboard, the settings check, to-dos, repeat runs, GitLab and Rally servers (without their tokens)
  and nearly all of the app's own settings. New limits of automatic cleanup wait on the *Stored data* page until you have seen what they would delete.
- **Automatic cleanup,** on the *Stored data* page: choose how many recorded runs, pipeline runs and database snapshots to keep, and for how long. Off until you
  turn it on, and *See what would be deleted…* lists every one before you agree. After that it runs when the extension opens and after each run. *Pin* a run or a
  snapshot to keep it for good. The latest run of a task or pipeline, its latest run that worked, and runs still going always stay. Shared with the desktop app
  when both use the same data.
- **Preflight checks can look at AWS Batch:** *+ AWS rule* in a check on the *Database* page asks whether the job queue is on, whether its compute environments
  can take jobs, and whether the newest version of the job has the number or image tag you expect. A rule blocks the start or warns. A check can have
  database rules, AWS rules or both. AWS is only read, with the sign-in of the *AWS Batch* page; when it can't be asked, the start is blocked. Your role needs
  `batch:DescribeJobQueues`, `batch:DescribeComputeEnvironments` and `batch:DescribeJobDefinitions`. Works without a project.
- **A Preflight step in pipelines** goes on only if a check isn't blocked, so a script that starts a job can be guarded too.
- **The GitLab build of an AWS Batch run:** when a job's image has a build number in its tag, such as `orders:build-4821`, the *AWS Batch* page shows that build's
  commit, branch and time, and the commits since the last good run. *Find the cause* can go by it too. Set it up once for each job name; it is tried on the open
  job before you save. Only the GitLab you connected is asked, and only read. Works without a project.
- **Repeat a task with different options,** in the *Runs* tab of *Tasks & logs*: choose the options to try, such as other arguments, JVM options, a Spring
  profile or a variable, and how many times to run each. They run one after another, and one table shows times, error lines and totals side by side. A
  task you choose can put the data back before each run. With a snapshot set, everything stops when a run would start from other rows than the first,
  and the changed rows are shown. Works without a project.
- **Folder and branch below each Claude chat:** the last line names the code folder of the chat's project and its Git branch, so chats about different worktrees
  are easy to tell apart. It follows when you switch branches, also in a terminal. Without a project it's the folder open in VS Code.
- **Run a Spring `@Query`:** *Run query* above each `@Query` in a Java file opens it beside your code. Fill in its values and see the rows, its SQL, or why it is slow.
  Queries that use Java class names are put into SQL by your project's own Hibernate, so the project has to be compiled and a JDK has to be there; *Build the
  project* does that with your Maven or Gradle. Queries that change data are never run: *Show rows it would change* lists them, with each new value beside the
  old one. *Queries in code* on the *Database* page lists all of a folder's. Works without a project.
- **S3 files,** in *Data*: go through your buckets and folders, read the start of a file (CSV as a table, JSON set out, gzipped ones too) and download a whole one.
  Keep the folders you use at the top, or paste an `s3://` address. Addresses in an AWS Batch job's command and settings open there. Read-only, with the same AWS sign-in.
- **SQS queues,** in *Data*: how many messages wait in each queue, how many are being worked on, how long the oldest has waited, and where failed ones go. The messages
  themselves are shown for dead-letter queues only, and you are asked before each look, because AWS adds 1 to a message's receive count when it is looked at.
- **DynamoDB,** in *Data*: find a table's items by key, in the table or one of its indexes, 50 at a time, and see each as JSON. *Show 25 items* gives a first look when you
  don't know a key. Read-only, and it never reads a whole table, because that can slow down the programs that use it.
- **Local AWS,** in *Run*: start a stand-in for AWS on this computer with one button, and have the queues, topics, DynamoDB tables, S3 buckets, secrets and
  parameters your program needs created in it, with test data from your files. Names your code uses are offered for the list. Tasks you choose get its address and
  made-up keys instead of your AWS sign-in, and don't start without it; the S3, SQS and DynamoDB pages can look inside. You download the stand-in yourself: Floci
  (one file, no Docker) or moto (Python). Nothing is sent to AWS for it. Batch jobs and Lambda functions don't really run in it, and programs with the older AWS
  library for Java (1.x) ignore it, which the page warns about.
- **Up to six tabs side by side,** instead of two: drag a tab to the right part of a side to open a new one after it, or use the button at the end of the tabs.
  Drag the lines between them to resize, and double-click one to make all equally wide. Claude chats beside each other all write their answers live. When the
  sides don't all fit, the area scrolls sideways.
- **Job result:** a job can end with exit code 0 though some records failed. In a task's settings, say where its log has the totals and set a limit, such as
  *failed is at most 0*. A run over it is marked failed, also in pipelines, schedules and for Claude, and its totals are kept with a recorded run. *Pick from the
  log…* lists the numbers of the last run. A total that never comes fails the run too, unless you say it may be missing. A pipeline's *Shell script* step has the
  same under *More checks*.
- **Fake services can answer by request:** *Only when…* limits a scenario's line or a response to some requests, by a part of the address, a query parameter, a
  header, a body field or the body's text. Customer 2 can fail while everyone else succeeds, or get data of their own. The request list says which condition applied.
- **Why it hangs** (under *Run*, or *Why does it hang?* on a running Java task): takes three thread dumps of a Java service on your computer, also one that
  wasn't started here, and says what is stuck: deadlocks, locks and who holds them, an empty connection pool and who uses it, waits for a database or another
  service, and loops that keep the processor busy. Virtual threads (Java 21 and later) are in it too, grouped by where they wait, also those that can't
  start because no thread is free to run them. Click a line of your code to open it. The service goes on running. For one in Docker or on a server, give its
  Spring Boot Actuator address; a dump you already have can be opened or pasted. Claude can explain it, once Claude chat is set up and only when you press
  the button. Needs a JDK, not only a JRE. Works without a project.
- **Claude Code setup,** in the *Claude* group: see and change what Claude Code works with on this computer, yours and each project's. Skills, slash commands,
  subagents, `CLAUDE.md` files and rules, hooks, MCP servers, plugins, permissions and settings files are on one page. Turn a skill or a server off, change
  when a skill is used, make a new one, or approve a server from a project's `.mcp.json` after seeing its whole command. Keys and tokens stay hidden until you
  press *Show*. Changes to settings have *Undo*, and a file that changed meanwhile isn't written over. Nothing is sent, unless you ask Claude to write a skill for you.
- **Knowledge,** in the *Claude* group: keeps what you and Claude said in your Claude Code sessions and searches all of it, also after Claude Code has deleted
  them. Off until you press *Turn on*. It stays on the computer the extension runs on and isn't encrypted; passwords and tokens that are recognised are taken
  out first. Commands and their output aren't kept. *Settings…* leaves out folders, or deletes everything. Needs VS Code 1.101 or newer.
- **Settings check,** in the *Code* group: every setting of a Spring service with its default in the code, its value in the settings files and in a database
  table, for your environments side by side. It marks which one wins, and lists what is missing, what differs and what the code no longer reads. Click a
  setting to see where each value comes from and open that line. Passwords, keys and tokens are compared but never shown. Files and the database are only
  read, and no value is saved. Variables set only on a server aren't seen. Works without a project.
- **What runs may reach,** on a task or pipeline: list the addresses a run may connect to, such as your fakes and a local database. Anything else is refused,
  and the task's *Blocked* tab lists it with the setting it comes from, so a forgotten setting can't call the real service. Works for Java 8 and later, and for
  programs that follow the proxy variables, such as curl, git and the AWS CLI, with no administrator rights and no change in your code. What can't be blocked,
  such as AWS's CRT client or Windows PowerShell 5, is watched about once a second and by default ends the run, but some data may have been sent by then.
  Programs in Docker, in WSL or on other computers aren't seen. Works without a project.
- **Projects,** in the *Work* group: all your projects in one list, each with its code folder, branch, tasks and latest run. Open a row to start or stop its
  tasks, see its latest runs and what is scheduled next, or switch to it. Filter by name, folder or branch. Everything is read from your computer and nothing
  is fetched, so what is left to pull is as of your last fetch.
- **GitLab:** the merge requests page starts with your own open ones. Choose *Everyone's* above the list, or press *Show everyone's* when you have none.
- **JUnit test from a request:** *Code ▾ → JUnit test…* turns a saved request and its checks into a JUnit 5 test class, to copy or to save with your
  project's tests. Assertions and script tests, Postman's too, become JUnit assertions; one that can't be turned into Java is listed and left as a
  `TODO`. Passwords and tokens never go into the code: the test reads them from environment variables.
- **Find my Whisper:** under *Speech to text with your own Whisper* (*Chat settings*), one button finds the Whisper on your computer, tests it and fills in the
  settings. The microphone button in Claude chat does this by itself the first time. When there is none, it shows the commands to get it, to copy and run
  yourself: the extension downloads nothing.
- **Test coverage of your changes:** *Compare branches* marks the changed lines that no test runs, and the ones that are only partly tested, from the JaCoCo
  report of your Maven or Gradle build. *Run the tests with coverage…* makes one without changing your build files. A Rally ticket's *Tests* step
  lists the untested lines before you open the merge request. *Compare branches* also works without a project now.
- **QA test plan from a Rally story:** on a story's or defect's page, Claude drafts a test plan from the acceptance criteria, and from what your branch
  changes when there is one. Read it, change it and save it as a note in your Obsidian vault. It can follow a template or a plan you already have there.
  Claude lists what it wasn't sure about, and a note that is there is only replaced when you say so. Nothing is written to Rally. Works without a project.
- **End of day,** on the *Morning* page: what you did today, or on the last working day, as a summary for a standup. It lists your commits, the merge
  requests you opened, your Rally stories, recorded runs of tasks and pipelines, and the to-dos you ticked off, for all your projects and the open folder. Untick
  what doesn't belong, add what it can't know, and *Copy*. Claude can write it shorter, only when you press the button, and *See what's sent* shows
  exactly what goes out. It only reads, and posts nothing.
- **Compare two pipeline runs:** a finished run says what changed since the run before: which steps, script checks (`PASS`, `WARN` and `FAIL` lines),
  requests and tests newly fail or warn, which checks are no longer reported, and what got better. *Compare…* lists them and lets you choose another of
  the runs that are kept, and *Save report…* includes the comparison. Works without a project.
- **Wait for an AWS Batch job in a pipeline:** put an *AWS Batch job* step between a script's `before` and `after` steps. Press Run, start the job in AWS
  when the pipeline says so, and the `after` step runs by itself once the job has succeeded. A job that fails stops the pipeline with its exit code and
  reason. The step shows the job's state and follows its log, and waits for you when the AWS sign-in expires meanwhile. It only reads from AWS: it can't
  start or stop a job. It works without a project too.
- **Scripts that start work in AWS ask first:** a pipeline's *Shell script* step that submits an AWS Batch job, or starts or stops other work in AWS, runs
  only after your yes. If the script has a dry run, that comes first and is shown with the question. Any other script can be set to ask too. Schedules
  and Claude can't run one that asks. The submitted job's ID stays with the run and opens on the *AWS Batch* page.
- **Compare tables, a new step in pipelines:** check that two tables, or two saved queries, have the same rows, such as what an old and a new version
  of a job wrote. Say which columns match the rows, which may differ, and which rows count. The result lists each value that isn't the same. The
  database is only read, and it works without a project.
- **Compare the schemas of two databases,** on the *Database* page: choose two connections, such as test and preprod, and see which tables, columns, indexes,
  constraints, views and enum types differ. Choose your Liquibase changelog too, and each difference says why: a change that ran on one and not yet on the other,
  one that was edited after it ran, or none, so it may have been made by hand. Click a difference to read the change behind it. The schemas can have
  different names. Only the structure is read, never rows, nothing is changed, and it works without a project.
- **Meeting notes,** in *Work*: Claude turns a meeting's transcript into a summary, decisions and to-dos, for you to check, change and save to your Obsidian
  vault. Open a transcript that Teams or Zoom saved (`.vtt`, `.srt`, `.txt`, `.md`) or paste its text; recordings you transcribed in the desktop app are
  listed too when the data is shared. Nothing is sent until you press *Write the notes*: *See what's sent* shows the exact text, and you can leave lines
  out. Each point links to what was said. Works without a project.

## 0.7.0

- **SQL reports:** *Open .sql file…* on the *Database* page runs a `.sql` file you already have, read-only and without `psql`. Several queries in one file each
  get a tab. When the file names another environment's schema, a line says so and your connection's is read instead, unless you choose otherwise. Rows that
  only have a name become headings, and you can choose rows whose values should be 0, or anything else, to have the others marked. *Copy* pastes as a table
  into an email, and *Save as CSV…* keeps every column. A query may take up to 15 minutes if you set that. Works without a project.
- **Scripts that wait or change data, in pipelines:** an imported script that waits for something, or puts things back when it ends, gets no time limit
  (it was ended after 10 minutes). Your saved connections only read, so a script that tries to change data over one is now ended there and fails, where
  it could go on without its change and pass. A step's settings say when the script has SQL that changes data.
- **Dataview queries in your vault's notes** show their results: tables, lists, tasks and calendars, and `= this.due` within a sentence. You don't need
  Obsidian or the Dataview plugin for it. Results follow your files as they change, and *Edit query* shows the query again. It only reads: click a task to
  open its note at that line, and tick it there. `dataviewjs` blocks are JavaScript, so they stay text and are never run.
- **Labels and tags for tasks and pipelines, and Claude can run them:** say what a task is for, tag it, and click a tag to see only those. In Claude chat,
  ask for one by name or for all with a tag, such as "run everything tagged smoke". A card shows the commands first, and nothing runs until you press its
  button. Claude then gets how each went and its last lines, without passwords. Claude Code can do the same through the MCP server, only with the new
  setting *Allow running tasks and pipelines*, which is off at first.
- **Validation scripts in pipelines:** a *Shell script* step can be given variables, one of your database connections (`psql` starts read-only), or a
  password you type each time it runs, which is never saved. `PASS`, `WARN` and `FAIL` lines are counted, and a run can be *passed with warnings*. *More
  checks* sets which exit codes are only warnings, and what a script must or must not say. **Import scripts…** makes a pipeline from `.sh` files you
  have; one that runs `before` and `after` something becomes two steps. A script that asks for something no longer waits until its time limit.
- **Set things up by asking Claude:** in Claude chat, write what you want, such as "add our Liquibase changelog" or "run the smoke test every weekday
  morning". Claude shows what it would add or change on a card, and nothing changes until you press its button. You can edit it first, and *Undo*
  takes it back until you close API Workbench's tab. Claude can't delete anything this way, or set a password. It is sent the names, commands and
  file paths of the project's setup, not its passwords; *Settings → What Claude is sent* leaves it out.
- **Find the cause** of a failed job, on the *AWS Batch* page: one page with the errors in its log grouped by cause, the database rows they name and what
  sets those apart, and the commits that were new in that run, rated *likely*, *possible* or *unlikely* by the lines they changed. Claude can write up
  the cause and how sure it is, only when you ask; row values are left out unless you tick them. It only reads, and works without a project.
- **Morning,** first in *Work*: one screen for the start of the day, for all your projects. It lists the AWS Batch jobs, GitLab pipelines and schedules that
  failed since 17:00 on the last working day, the merge requests that wait for your review, your Rally stories and your to-dos. It is in front the first
  time you open API Workbench each day, and never opens by itself over a file; its menu turns that off. It only reads from services you have connected.
- Web links in Markdown files and in the terminal page open now; before, clicking them did nothing in VS Code.
- **From a Rally ticket to its merge request:** four steps across a ticket's page. Make or pick its branch, run your tests and see which failed, have
  Claude hold the acceptance criteria against the branch, and write the merge request's title and description. *Push and open in GitLab* then opens
  GitLab's page in your browser with it filled in, and you press *Create* there. After that the step shows its pipeline and approval. Nothing is
  changed in Rally or GitLab by the extension; it pushes your branch only when you press the button.
- **Alerts,** on the Dashboard: a message when an AWS Batch job or a GitLab pipeline you watch fails, or a schedule's run, with a button that opens it. Add one
  from the *AWS Batch* or *GitLab* page or with *+ Alert*. They work for each project and without one, look once a minute while VS Code is open, also with API
  Workbench's tab closed, and only read. You are told when the AWS sign-in has expired and nothing is watched, and again of what failed meanwhile once you sign in.
- **Obsidian vault,** in *Work*: connect your vault's folder, then read, search and edit its notes in API Workbench, with its tags, links, properties
  and daily notes. It reads the files directly, so Obsidian needs no plugin and doesn't have to be open, and nothing is sent anywhere. A `sql` block in
  a note gets a *Run* button: choose one of your Postgres connections and the rows show below it. Queries are read-only and run only when you press *Run*.
  Works without a project.
- **Why is it slow?** on the *Database* page, beside *Run*: shows in plain words how Postgres runs a query, which step takes the most, and the index
  that might help, to copy. It asks only for the plan at first; *Run and measure* runs the query, for at most 30 seconds, for the real times. Databases
  are still only read, so the app never creates an index itself. Also for the queries that Claude writes, and without a project.
- **Customize a Rally ticket's page:** the new *Customize* button shows, hides and moves its fields and sections, and adds your workspace's other fields,
  custom ones too. The choices hold for every story, defect and task and stay on your computer. Nothing is changed in Rally.
- **Markdown history,** in *Code*: a page with every Markdown file you opened, from any folder and workspace and with no project needed, by day with the times or
  by file with how often. Nothing drops off by itself. Files opened in the desktop app are in it too when the data is shared. It starts counting with this
  version; Markdown files already in Recent Files are listed without a date.
- **Odd files no longer hold the extension up:** `.sql` files with thousands of quotes or comments that never end, and notes with data in one very long line.

## 0.6.0

- **A calmer look:** the sidebar, editors and panels are rounded surfaces with gaps instead of lines, and buttons, tabs, fields and menus have softer
  corners and fills. Colours still come from your VS Code theme. In dark themes the methods and results (GET, POST, passed, failed) are less bright. With
  *API Workbench › Theme* set to `app`, dark mode is the app's new blue-grey.
- **A tidier side panel and left bar:** the pages are in seven groups now, Requests, Code, Run, Data, Work, Claude and More, instead of an icon
  each. In the side panel the groups fold. In the app's tab a group opens the page you were on last in it, with the others listed by name. Pin a page
  to give it an icon of its own. Pages you had hidden stay hidden, and the order you chose is kept within each group. **Pipelines** has its own page in *Run*.
- **Speak to Claude chat:** the microphone button beside the message listens until you press Done, and the Whisper installed on your computer writes
  down what you said, to look at before you send it. No file is saved: the sound is only in memory. It needs ffmpeg (or sox) like Record Audio;
  choose your Whisper under *Chat settings*.
- **Encoded messages in Claude chat:** the same button takes a message that another computer plays with **Play Text as Sound**, and puts the decoded
  text in the message box. No file is saved, and it takes no Whisper.
- **Recent Files,** in the activity bar view: the last 50 files you had open in VS Code, newest first, in any folder and with no project needed.
  Click one to open it again.
- **Claude chats in separate tabs:** a new topic leaves the one you had open in a tab of its own, and *Open in its own tab*, Ctrl- or ⌘-click or
  middle-click does it for any topic. Several can be answered at once, also side by side; a tab shows when Claude is writing or has a new answer. They
  are tabs inside API Workbench, and are there again after a restart.
- **Pipelines,** in *Run*: steps you put in the order you like and run with one button. A step runs a `.sh` script, your tests or a folder of
  requests, checks the result of a saved database query, watches a log for errors, waits for a line in it, or starts a task. Each step can stop the
  pipeline when it fails. A run shows every step's result, time and output; start again from the step that failed, or look at earlier runs. On Windows
  scripts run in Git Bash, which comes with Git for Windows. Databases are only read. Pipelines also work without a project, and in `api-client.json`.
- **Dashboard,** in *Run*: run tasks and pipelines at the times you choose, see how they went, and put saved queries, flagged log lines, request
  results and task states in panels, as numbers, tables or charts. Works for each project and without one. Schedules run while VS Code (or the
  desktop app) is open: with API Workbench's tab closed, one that is due opens the tab behind your file. A run missed meanwhile starts at the next opening.
- A database that asks for a password when the connection has none now says so, instead of waiting without an end.

## 0.5.0

- **Claude chat without a private address:** the private Bedrock address is optional now. Left empty, Claude is reached at Amazon's public address
  for your region, over the internet, still in your own AWS account and never at Anthropic. The setup and the line under each question say so.
  With a private address filled in, the app uses only that, as before.
- **Claude chat where a company inspects web traffic:** give the setup your company's certificate file. *Fill in from Claude Code's settings* takes
  it over from `NODE_EXTRA_CA_CERTS`. The connection check says when your company can read the traffic.
- **Record Audio** shows a live wave of the sound next to the time in the status bar, so you see that the microphone hears you.

## 0.4.0

- **Story changes,** a new section: what changed for each story or branch, and how much of it you have read. Database, security and logic files
  come first; tests, formatting and generated files are folded away. Tick a file once you have read it: if it changes again the tick clears, and
  only what's new since then is shown. Files that Claude Code edited say so, with the session. Make **epics** and tag stories and branches to
  them; a story's parent in Rally is offered. Rally and your repository are only read.
- **Liquibase** reads Groovy changelogs too, next to XML, YAML, JSON and SQL. The files are never run: changes made by a loop, a condition or your
  own code aren't listed, and a note names the lines.
- **Edited by Claude,** in the activity bar view: every file Claude Code edited or created in the folders open in VS Code, by session, with no
  project needed. It keeps up while Claude works. Click a file to see what changed.
- **Claude chat setup:** *Fill in from Claude Code's settings* takes the AWS profile, region, private Bedrock address and model from Claude Code's
  `settings.json`, for you to look at before you turn the chat on. Keys and tokens in that file are not taken over.

## 0.3.0

- **Shift Shift** opens search everywhere in API Workbench's tabs and its activity bar view: requests, API operations, actions, settings,
  pages, and now files by name. The command **API Workbench: Search Everywhere** does the same from anywhere.
- Fixed: **Import → api-client.json** did nothing. The same went for **Requests from an api-client.json**, **Token source from file**,
  **Restore from backup**, the collection runner's data file, and opening a file in Tools → Diff.
- An `api-client.json` at the root of the folder open in VS Code is offered for import when API Workbench opens, if no
  project uses that folder yet.
- The app's notices show at the bottom left of its tab, where VS Code's own notifications don't cover them.
- Each request in the list shows its full path, and a line under the URL shows the whole address with variables filled in. Copy
  either from the **Copy** button or the request's right-click menu; secret variables stay as `{{name}}`.
- **Git page:** a file's changes open without the delay.
- **Project commands** has a new look: groups of cards, an **Add command** button and a search. Its new **Swagger** tab reads the API
  documents of your running services, instead of Services, and lists their operations.
- **CloudWatch logs:** find log groups, keep the ones you use, search them by time, words and stream, and follow new lines. Read-only.
- **AWS Batch and CloudWatch logs** have their own links in the side panel. Signing in lists the profiles in your local AWS files (or
  another folder), and signs in again in your browser when single sign-on has expired.
- **Liquibase,** on the Database page: which changes of a changelog have run in a database, which haven't, which are skipped and why,
  and what the database has that the files don't. Reads XML, YAML, JSON and SQL changelogs, for Postgres. It never runs a change.
- **Database:** queries that call a database function which can't be checked for changes to data (it puts its SQL together as it
  runs, or isn't written in SQL) are refused, on top of the read-only transaction every connection already uses.
- **Performance page:** how full each drive is, and your busiest and longest-running processes, each with a command to copy that ends
  it (`kill`, or `taskkill` on Windows).
- **Without a project:** Tasks & logs, Project commands, AWS Batch, CloudWatch logs, Database, Record timeline and Actuator work with
  **No project** chosen in the project menu. Project commands then come from the folder open in VS Code, or one you choose. The
  project you had in front, or none, comes back when API Workbench opens again.
- **Tasks & logs** is among the links in Tools, and its link in the side panel opens the page as well as the list.
- **Maven's settings.xml:** choose one in API Workbench's own **Settings → Maven**, and tasks and Project commands run `mvn` and `./mvnw` with
  it. A task can name another one.
- **Claude chat:** "Why did this fail?" answers on the response, with notes on the server log lines, and "Ask Claude" does the same on
  CloudWatch logs. It runs on Amazon Bedrock in your company's AWS account, over a private address only, and is off until you set it up.
  Claude asks before it sends a request or searches a log. This replaces the old way, which sent data to Anthropic.
- **Claude chat, projects and topics:** the Claude view lists your projects with topics under each. Every topic is its own conversation,
  which you can rename, move or delete. A question on a response or a log becomes a topic of that project.
- **Claude reviews your changes:** on **Compare branches**, *Review changes* puts Claude's notes between the changed lines, with a fix to copy
  where a few lines would do. You can see what is sent first, and leave files out. It uses the same private Bedrock connection.
- **Claude fixes a failed build:** when a task on **Tasks & logs** fails, Claude reads its output and the files it names, says why, and shows a change.
  Apply it with a click, run the one test that failed, or undo it. Nothing changes before you press Apply.
- **Ask the database:** on the **Database** page, write a question and Claude writes the query. You see it first and press Run, edit it or save it.
  It can only read. Claude gets the names of tables and columns, and never their rows.
- **Describe a request:** say what a request should do, and Claude writes it from your API spec. It is checked against the spec and opens as a
  request, with a test for the expected status if you want one. Nothing is sent until you press Send.
- **Suggest tests:** on a response, Claude suggests checks to run after each send, each with a reason and tried on that response first. Tick the ones
  to keep, and they are added to the request's script.
- **Is this ticket done?** On a story or defect on the Rally page, Claude compares the acceptance criteria with your branch: what is done, what can
  still go wrong and what is missing, with the lines to look at. Add the open points to your to-do list, or have it write a merge request description.
- **Claude Code sessions** saved on this computer are listed below the topics. Find one by title or folder, read it, and copy the command that
  resumes it. It works with the chat off, and sends nothing.
- An action that fails says what went wrong, instead of doing nothing.
- Fixed: a password on the first line below another key in YAML text was not taken out before the text went to Claude.
- Passwords and tokens are also recognized in XML, code, commands, name and value pairs, nested settings and quoted text with
  spaces, before text goes to Claude or into a saved run or history.
- The extension's data folder can only be opened by your own account on a shared computer.
- **Redirects to another site** no longer take API keys and tokens typed as headers along; a warning lists the headers left out.
- A response over 200 MB, also once unpacked, is refused with a message.
- An API document read from an address can be 20 MB at most, and YAML that repeats its parts millions of times is refused.
- Typing a URL stays quick with thousands of requests in the list, and so do long Claude chats while an answer comes in.

## 0.2.0

- Runs the current API Workbench, with what the desktop app gained since October:
  - **Database:** saved read-only Postgres queries, snapshots before and after a job, and preflight checks.
  - **GitLab, Rally and AWS Batch,** read-only: merge requests, pipelines and issues; stories and defects; jobs and their logs.
  - **Tasks:** recorded runs, errors grouped by cause, and a record's timeline.
  - **Git page** (graph, staging by line, branches, stashes, worktrees), comparing branches, and a Performance page.
  - **Swagger viewer,** project commands, a to-do list, and fake services.
- With the desktop app open too, what either saves is merged instead of the last one to save winning. The desktop app has to be up to date.
- **Auth:** OAuth 2.0 browser sign-in (with a redirect URL on this computer), API key, AWS Signature, Digest and NTLM.
- **Import** Insomnia and Bruno collections; Postman imports keep form data, scripts, auth and environments.
- GraphQL subscriptions run as live connections, and cookies are kept separately for each site.
- gRPC methods can be loaded from the server (reflection), without a `.proto` file.
- Updated the WebSocket and certificate libraries (ws, node-forge) to versions without known vulnerabilities.
- The app's terminal opens in VS Code's Terminal panel.
- **Tab history:** the clock at the end of the app's tabs, or Ctrl+Alt+H (⌃⌥H), lists the tabs you had in front, open or
  closed, and is still there after VS Code restarts.
- Keys that VS Code uses itself, such as Ctrl+N and Ctrl+Shift+F, no longer also run the app's command.
- API Workbench's tabs use VS Code's color theme and fonts, high contrast included, and change with them. For the
  app's own dark or light look, set `apiWorkbench.theme` to `app`.
- Fixed: **Tools** in the side panel was blank.
- Fits narrow tabs: buttons and tabs wrap instead of being cut off, the method, URL and Send share a line, and the
  request and response stack when there's no room side by side.
- The activity bar view has the desktop app's icons (Requests, Files, Source control, Database, GitLab and the rest) in place of the
  list of links. Each opens its section in the app's tab. Audio lists the audio commands; the data folder and the extension's
  settings are in the view's **⋯** menu.

## 0.1.1

- A shorter Marketplace description; the full documentation stays in the repository's README.

## 0.1.0

First release.

- API Workbench in a VS Code tab: build, send and debug HTTP, GraphQL, gRPC, WebSocket and Server-Sent Events
  requests, with its Tools and Notes windows beside it.
- Shares the desktop app's projects, history, accounts and settings (macOS and Windows), or keeps its own.
- Record Audio: records the microphone to a file with ffmpeg or sox.
- Text as sound: Play Text as Sound, Save Text as Audio and Decode Audio Message, in audiomodem.py's format.
