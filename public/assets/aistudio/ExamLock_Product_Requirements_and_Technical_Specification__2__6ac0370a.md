# ExamLock --- Product Requirements & Technical Implementation Specification

**Document type:** Product Requirements Document (PRD) + Technical
Design Brief\
**Project:** ExamLock (working name)\
**Version:** 1.0\
**Status:** Initial implementation specification\
**Primary objective:** Build a low-cost, Chrome-based examination
management platform for approximately 100 students, with QR-based
teacher authorization, browser-activity monitoring, server-controlled
exam sessions, randomized assessments, and teacher-controlled
suspension/re-entry.

------------------------------------------------------------------------

## 1. Instructions for the AI coding agent

You are building a real, maintainable examination platform---not a
static mockup or a collection of disconnected demo screens.

Before writing code:

1.  Inspect the existing repository, its framework, package manager,
    conventions, and current implementation.
2.  Do not overwrite working code or configuration without understanding
    it.
3.  If the repository is empty, initialize the stack described in this
    document.
4.  Create and maintain `IMPLEMENTATION_PLAN.md` with phased tasks and
    checkboxes.
5.  Implement the project in the exact priority order in Section 19.
6.  After each phase, run the relevant linting, type checks, tests, and
    build.
7.  Do not claim a feature works until it has been implemented and
    tested.
8.  Use secure server-side authorization. Never trust client-side role
    checks, timers, marks, QR status, or violation decisions.
9.  Where an external service requires credentials, provide a clear
    `.env.example` and setup instructions. Never invent credentials.
10. If a requirement is technically impossible in a normal browser,
    implement the strongest honest alternative and document the
    limitation. Do not fake operating-system lockdown.

The product should be polished, responsive, accessible, and
production-minded. Prefer simple, reliable engineering over unnecessary
complexity.

------------------------------------------------------------------------

## 2. Product vision and goal

Build **ExamLock**, a browser-based examination management platform
inspired by the QR-authorized examination workflow used by
GIAIC/Panaversity.

The platform will be used by an educational institution to conduct
supervised online examinations. Students use their existing browsers and
devices. Teachers use a separate teacher dashboard/PWA to scan a
student's QR code and authorize entry into an exam.

### Core goals

-   Work in ordinary Google Chrome wherever possible, on Windows
    laptops, Android phones, and iPhones.
-   Do not require students to install Safe Exam Browser or a separate
    examination app.
-   Use QR-based identity verification and teacher authorization.
-   Provide an examination interface with one question visible at a
    time.
-   Randomize question selection, question order, and answer-option
    order where appropriate.
-   Save answers reliably and automatically.
-   Use browser APIs to detect observable interruptions such as page
    visibility changes and fullscreen exits.
-   Record incidents and apply a configurable warning/suspension policy.
-   Allow a teacher to review and reauthorize a suspended student.
-   Preserve answers and remaining time when a session is suspended or
    resumed.
-   Provide administrators with exam creation, question-bank management,
    student management, results, and audit logs.
-   Initially support approximately 100 students taking an exam, subject
    to free-tier service limits and load testing.
-   Keep initial software and hosting expenditure as close to zero as
    practical by using free/open-source tools and free service tiers.

### Non-goals

The platform must not claim to make cheating impossible.

A normal website in Chrome cannot: - Fully lock Windows, Android, macOS,
or iOS. - Reliably detect every app switch or every use of another
device. - Prevent all screenshots, photographs, screen recording,
external assistance, or use of a second phone. - Inspect all processes
running on a student's device. - Reliably block operating-system
shortcuts or system navigation.

ExamLock is a supervised assessment and incident-management system---not
a guaranteed kiosk or secure-browser replacement.

------------------------------------------------------------------------

## 3. Users and roles

Implement role-based access control with these roles:

### 3.1 Administrator

Can: - Manage students, teachers, classes, batches, and subjects. -
Import students from CSV. - Create and manage examinations. - Create and
manage question banks. - Assign exams to batches or individual
students. - Configure exam duration, availability, randomization, and
violation policy. - View live exam sessions. - View and export
results. - Review incident logs and audit logs. - Manage platform
settings.

### 3.2 Teacher / Invigilator

Can: - Sign in to the teacher dashboard. - View only exams and batches
they are assigned to, unless granted broader permissions. - Select an
active exam and batch. - Scan a student's QR code using a supported
device camera. - Verify the student's identity using registered details
and, if available, a profile photograph. - Authorize an eligible
student. - View live session states and incidents for assigned exams. -
Suspend or resume a student session where permitted. - Record a manual
invigilation note. - Review a student's incident history.

Teachers must not be able to change marks, correct answers, or alter
exam settings unless explicitly granted an additional permission.

### 3.3 Student

Can: - Sign in securely. - View assigned and upcoming examinations. -
Open an exam's check-in page. - Display a temporary QR code for teacher
authorization. - Start an authorized examination. - Answer questions and
navigate according to exam settings. - See the remaining time and save
status. - Submit the examination. - See a submission confirmation. -
View results only when the institution releases them.

### 3.4 Optional future role: Results reviewer

A read-only role for staff who need to review results and examination
incidents without changing exam configuration.

------------------------------------------------------------------------

## 4. Recommended technology stack

Use stable, compatible versions and verify current documentation before
installing packages.

  -----------------------------------------------------------------------
  Layer                   Recommended technology  Purpose
  ----------------------- ----------------------- -----------------------
  Web application         Next.js with App Router Student, teacher, and
                                                  admin interfaces

  Language                TypeScript              Type safety

  UI                      React                   Component system

  Styling                 Tailwind CSS            Responsive styling

  UI primitives           Accessible component    Consistent interface
                          library such as         
                          shadcn/ui, if useful    

  Backend/database        Supabase                PostgreSQL database and
                                                  managed backend

  Authentication          Supabase Auth           User sign-in

  Realtime                Supabase Realtime       Session-state updates
                                                  and teacher
                                                  notifications

  Server logic            Next.js Route Handlers  Trusted operations
                          / Server Actions where  
                          appropriate             

  QR generation           `qrcode` or a           Student QR display
                          maintained equivalent   

  QR scanning             `html5-qrcode` or       Teacher QR scanning
                          another maintained      
                          camera-based scanner    

  Validation              Zod                     Validate inputs and
                                                  server payloads

  Forms                   React Hook Form where   Form state and
                          useful                  validation

  Testing                 Vitest/Jest and         Unit, integration, and
                          Playwright              end-to-end tests

  Hosting                 Vercel free tier or     Initial deployment
                          another suitable host   

  Source control          GitHub                  Version control
  -----------------------------------------------------------------------

### Stack rules

-   Use Supabase PostgreSQL as the authoritative data store.
-   Use Supabase Auth for authentication; do not create a homemade
    password system.
-   Use Supabase Row Level Security (RLS) for database access control.
-   Use server-side code for authorization, exam timing, answer
    submission, QR redemption, marks, and session transitions.
-   Use Realtime only as a delivery mechanism. A realtime message must
    never be the sole proof that an action is authorized.
-   Keep service-role credentials exclusively on the server.
-   Do not expose secret keys in browser bundles.
-   Do not add paid services unless the project owner explicitly
    approves them.
-   Do not assume free tiers provide guaranteed uptime, backups, or
    unlimited usage.

------------------------------------------------------------------------

## 5. Application structure and navigation

Build one responsive application with role-specific protected areas.

Suggested routes:

``` text
/
 /login
 /forgot-password

/student
 /student/dashboard
 /student/exams
 /student/exams/[examId]/check-in
 /student/exams/[examId]/waiting
 /student/exams/[examId]/instructions
 /student/exams/[examId]/attempt/[sessionId]
 /student/exams/[examId]/suspended
 /student/exams/[examId]/submitted
 /student/results

/teacher
 /teacher/dashboard
 /teacher/exams
 /teacher/exams/[examId]/scanner
 /teacher/exams/[examId]/sessions
 /teacher/sessions/[sessionId]
 /teacher/incidents

/admin
 /admin/dashboard
 /admin/students
 /admin/teachers
 /admin/classes
 /admin/batches
 /admin/subjects
 /admin/question-banks
 /admin/questions
 /admin/exams
 /admin/exams/new
 /admin/exams/[examId]
 /admin/exams/[examId]/sessions
 /admin/results
 /admin/incidents
 /admin/audit-logs
 /admin/settings
```

Routes are a proposed structure; adapt them to the existing repository
if it already has a sound convention.

### Navigation requirements

-   Show only navigation items allowed for the signed-in role.
-   Protect every page and every server endpoint independently.
-   Redirect unauthenticated users to login.
-   Reject unauthorized role access on the server, not merely by hiding
    navigation.
-   Provide clear empty states, loading states, error states, and
    confirmation dialogs.

------------------------------------------------------------------------

## 6. Main examination workflow

This is the central workflow and must be implemented before secondary
features.

### 6.1 Before the examination

1.  Administrator creates an examination.
2.  Administrator assigns the exam to a batch or selected students.
3.  Administrator configures schedule, duration, question selection,
    randomization, and violation policy.
4.  Teacher opens the assigned exam in the teacher dashboard.
5.  Student signs in and sees the assigned exam.
6.  Student opens the check-in page.
7.  Server creates or retrieves an eligible check-in record and issues a
    short-lived, single-use QR token.
8.  Student's screen displays the QR code and a clear waiting status.

### 6.2 Teacher QR authorization

1.  Teacher selects the correct active exam in the teacher dashboard.
2.  Teacher opens the camera scanner and grants camera permission.
3.  Teacher scans the student's QR code.
4.  The teacher application sends the token to a server endpoint.
5.  The server validates:
    -   Token exists.
    -   Token is not expired.
    -   Token has not already been redeemed.
    -   Token belongs to the authenticated student.
    -   Student is assigned to this exam.
    -   Exam is open for check-in.
    -   The student does not have another active session.
    -   Teacher is authorized to invigilate this exam.
6.  Server returns the student's registered identity and session
    eligibility.
7.  Teacher visually checks the student and confirms authorization.
8.  Server atomically redeems the token and transitions the session to
    `AUTHORIZED`.
9.  Student's page receives a realtime update or polls the server and
    displays the authorized state.
10. The student reads the examination instructions and starts when
    ready.

A QR scan must not itself grant authorization. Require an explicit
teacher confirmation after identity review.

### 6.3 Starting an examination

When the student presses **Start Examination**:

-   Server verifies that the session is authorized.
-   Server verifies the exam is within its permitted start window.
-   Server creates the attempt's authoritative `started_at` and
    `ends_at` timestamps.
-   Server creates or retrieves the student's randomized question
    assignment.
-   Server changes the session to `IN_PROGRESS`.
-   Student is shown the exam interface.
-   Client timer is derived from server timestamps; it must not be
    authoritative.
-   The browser requests fullscreen following the student's direct
    click.
-   If fullscreen is unavailable or denied, show a clear explanation and
    follow the configured institution policy. Do not falsely claim the
    device is locked.

### 6.4 During the examination

-   Display one question at a time by default.
-   Show question number, progress, remaining time, and save status.
-   Allow Previous/Next navigation if the exam configuration permits it.
-   Save an answer on selection or edit, with debouncing where
    appropriate.
-   Confirm that the server accepted an answer update.
-   Recover unsent local changes after a temporary connection
    interruption, while clearly showing whether they have synchronized.
-   Monitor supported browser events.
-   Record incidents server-side.
-   Suspend a session only according to the configured policy.
-   Preserve all accepted answers and the original exam deadline when
    suspending.

### 6.5 Submission

-   Student can submit manually before the deadline.
-   Server automatically closes an attempt at the authoritative
    deadline.
-   Server validates the session and finalizes the attempt idempotently.
-   Server records `submitted_at` and final status.
-   No further answer edits are accepted after final submission.
-   MCQs are graded server-side.
-   Descriptive answers remain pending manual review if required.
-   Student sees a clear submission confirmation.
-   Results are visible only according to the exam's release settings.

------------------------------------------------------------------------

## 7. QR token security

QR tokens are sensitive temporary credentials.

### Requirements

-   Generate tokens using a cryptographically secure random generator.
-   Never use sequential IDs, student IDs, email addresses, or
    predictable values as QR secrets.
-   QR payload should contain a URL or opaque token, not student
    passwords or unnecessary personal information.
-   Store only a secure hash of the token where practical.
-   Use short expiry (configurable; a sensible initial default is 2
    minutes).
-   Make each token single-use.
-   Invalidate old tokens when a new token is issued.
-   Bind the token to the intended student, exam, and check-in session.
-   Redeem tokens atomically to prevent two teachers or devices from
    using the same token concurrently.
-   Rate-limit invalid scan attempts.
-   Do not place reusable secrets in URLs or logs.
-   Require an authenticated teacher and an authorized exam assignment
    to redeem a token.
-   Record the teacher who approved the check-in and the timestamp.
-   Never trust a student-provided `student_id` as proof of identity.

### QR refresh

Provide a **Refresh QR** action for expired tokens. Refreshing must
invalidate the previous token. Do not allow unlimited token generation
without rate limits.

### Teacher scanner fallback

If camera access fails: - Explain how to grant camera permission. -
Provide a manual token entry fallback only if enabled by an
administrator. - Apply the same server-side validation to manual
entry. - Never let manual entry bypass teacher authentication or exam
eligibility checks.

------------------------------------------------------------------------

## 8. Examination engine and question bank

### 8.1 Question types for initial release

Implement: - Single-answer MCQ. - Multiple-select MCQ only if grading
rules are clearly defined. - Short text response. - Long descriptive
response.

Do not add complex question types before the core examination workflow
is stable.

### 8.2 Question-bank fields

Each question should support: - Subject. - Topic. - Difficulty label. -
Question text. - Optional code block. - Optional image/media
reference. - Question type. - Marks. - Negative marks, optional. -
Answer options for MCQs. - Correct answer(s), private to authorized
grading logic. - Explanation, optional and not shown during an active
exam. - Status: draft, published, archived. - Creator and timestamps.

### 8.3 Randomization

At exam setup, support: - Select a configured number of questions from a
question bank or topic filters. - Randomize question order per
student. - Randomize MCQ option order per student. - Preserve the
generated order for the lifetime of the attempt. - Preserve the mapping
between displayed option order and correct answer. - Use a server-side
randomization process. - Store the resulting assignment so refreshing or
resuming does not reshuffle the exam. - Ensure each student receives
only questions assigned to their attempt. - Avoid exposing correct
answers or answer keys in client payloads.

If a question's options have semantic ordering (for example, steps in a
sequence), allow option shuffling to be disabled for that question.

### 8.4 Question navigation

Default behavior: - One question visible at a time. - Previous and Next
buttons. - A compact question navigator may show answered/unanswered
status without exposing question text. - Admin can configure whether
students may revisit previous questions. - Confirm before final
submission. - Clearly distinguish unanswered, answered, and flagged
questions if a review flag is implemented.

### 8.5 Question security

-   Never send correct MCQ answers to the browser during an active
    attempt.
-   Grade answers on the server.
-   Validate answer IDs against the student's assigned question.
-   Reject answers to questions not assigned to the attempt.
-   Reject answer updates after suspension or final submission.
-   Apply rate limits and payload validation.

------------------------------------------------------------------------

## 9. Browser monitoring and anti-cheating policy

### Important limitation

Ordinary Chrome on personal devices does not give a website complete
control over the device. Implement only observable and supported
signals. Never label a signal as proof of cheating.

### 9.1 Events to monitor

Use appropriate browser APIs, including:

-   `document.visibilityState` and `visibilitychange`.
-   `document.fullscreenElement` and `fullscreenchange`.
-   `window` focus/blur events, with caution.
-   Browser connection state events as supplementary signals.
-   Heartbeat requests to determine whether the session is still
    communicating with the server.

These events have limitations: - A phone call or notification may
interrupt focus. - Mobile browser lifecycle behavior differs across
platforms. - Some app switches may not be observable. - Browsers may
restrict fullscreen behavior. - Events can be missed if the page or
device is terminated. - A student can use a second device without the
exam browser knowing.

### 9.2 Incident types

Use a controlled enum such as:

``` text
FULLSCREEN_EXIT
PAGE_HIDDEN
WINDOW_BLUR
CONNECTION_INTERRUPTION
HEARTBEAT_MISSED
UNUSUAL_SESSION_RECONNECT
MANUAL_TEACHER_FLAG
```

Do not create an incident for every harmless focus fluctuation without
applying a sensible debounce/cooldown.

### 9.3 Suggested initial policy

Make policy configurable per exam. Suggested defaults:

-   First confirmed page-hidden or fullscreen-exit incident: record and
    show a warning.
-   Repeated confirmed incidents: suspend the session after the
    configured threshold.
-   Focus loss alone: log for review; do not automatically treat it as
    conclusive.
-   Connection loss: preserve the session and answers; show reconnect
    status. Do not automatically accuse the student.
-   Teacher can manually suspend a session if they observe misconduct.
-   Teacher can authorize resumption after checking the student.
-   Repeated or serious incidents are escalated for human review.

A practical starting policy might suspend after two qualifying
visibility/fullscreen incidents, but administrators must be able to
change the threshold.

### 9.4 Incident handling

When an incident is reported:

1.  Client sends an event type and minimal metadata to a server
    endpoint.
2.  Server authenticates the student and verifies an active session.
3.  Server validates the event type and applies rate limits.
4.  Server stores the incident with server timestamp.
5.  Server applies the exam's configured policy.
6.  If suspension is required, server atomically changes the session
    state to `SUSPENDED`.
7.  Realtime notification informs the student and teacher.
8.  Student's exam interface switches to a suspension screen.
9.  Accepted answers remain stored.
10. Teacher reviews the incident and chooses an authorized action.

Client-side JavaScript must not be able to declare itself authorized or
reverse a server-side suspension.

### 9.5 Do not implement

-   Secret webcam recording.
-   Secret microphone recording.
-   Keystroke logging.
-   Hidden screen capture.
-   Attempts to inspect all device processes.
-   Claims that screenshots or second-device use are fully detectable.
-   Automatic failure solely based on a browser event.
-   Invasive collection unrelated to exam integrity.

Clearly tell students what is monitored and provide a fair process for
reviewing incidents.

------------------------------------------------------------------------

## 10. Suspension, teacher reauthorization, and resumption

This is a critical feature.

### Session states

Use explicit server-controlled states:

``` text
PENDING_AUTHORIZATION
AUTHORIZED
IN_PROGRESS
SUSPENDED
RESUME_PENDING
SUBMITTED
AUTO_SUBMITTED
EXPIRED
CANCELLED
```

Define and enforce allowed transitions. Do not allow arbitrary status
updates from clients.

### Suspension behavior

When a session becomes `SUSPENDED`: - Stop accepting answer updates. -
Preserve all previously accepted answers. - Preserve the original
`ends_at` timestamp. - Display a clear message that the examination is
paused pending teacher review. - Do not reset the exam timer. - Notify
the assigned teacher. - Record the reason and incident reference.

### Reauthorization

1.  Student displays a new check-in QR or a session-specific re-entry
    QR.
2.  Teacher scans it.
3.  Server validates that the session is suspended and the teacher is
    authorized.
4.  Teacher reviews the student's identity and incident summary.
5.  Teacher explicitly approves or rejects re-entry.
6.  Server records the decision and teacher ID.
7.  If approved, server transitions the session back to `IN_PROGRESS`.
8.  Student reconnects and retrieves accepted answers.
9.  Remaining time is calculated from the original server deadline.

Do not create a fresh attempt or reset the timer when resuming, unless
an administrator explicitly uses a separate documented accommodation
workflow.

### Re-entry security

-   Re-entry tokens must also be short-lived and single-use.
-   A submitted, expired, or cancelled session cannot be reopened
    through ordinary reauthorization.
-   Every manual override must be audit-logged.

------------------------------------------------------------------------

## 11. Timer, autosave, and connectivity

### Server-authoritative timer

-   Store `started_at`, `ends_at`, and `duration_seconds` on the server.
-   Client displays remaining time based on the server deadline.
-   Refreshing the browser must not reset the timer.
-   Changing the device clock must not affect the exam.
-   The server rejects answers received after the deadline.
-   At the deadline, server finalizes the attempt idempotently.

### Autosave

-   Save every answer change promptly.
-   Debounce rapid text-input changes appropriately.
-   Show statuses: `Saving`, `Saved`, and `Not synced`.
-   Use server acknowledgements.
-   Avoid duplicate writes where possible.
-   Store answer version or update timestamp to prevent stale writes
    from overwriting newer responses.
-   Recover unsent changes after a network interruption where practical.
-   Clearly communicate that unsent changes may not yet be stored.

### Connection interruption

-   Detect lost connection as a technical event, not proof of cheating.
-   Keep a local temporary draft where safe and appropriate.
-   Retry synchronization with backoff.
-   On reconnect, fetch authoritative session state before accepting
    more edits.
-   If the server says the session is suspended or submitted, the client
    must respect that state.
-   If the exam deadline passed during disconnection, follow the
    server's deadline and institution policy.

------------------------------------------------------------------------

## 12. Admin dashboard requirements

Create a professional dashboard with the following modules.

### Overview

Display: - Total students. - Total teachers. - Active examinations. -
Students currently in progress. - Suspended sessions. - Submitted
attempts. - Recent incidents. - Recent administrative activity.

### Student management

-   Create, edit, deactivate, and search students.
-   Import students via CSV.
-   Validate duplicate student IDs and email addresses.
-   Assign batch/class.
-   Reset access through secure supported authentication flows.
-   Do not display plaintext passwords.

### Teacher management

-   Create/invite teacher accounts.
-   Assign exams and batches.
-   Activate/deactivate accounts.
-   Configure permissions.

### Batch, class, and subject management

-   CRUD operations.
-   Link students to batches/classes.
-   Link subjects and question banks to exams.

### Exam management

Fields: - Exam title. - Description/instructions. - Subject. - Assigned
batch/students. - Start and end availability. - Duration. - Total
marks. - Passing marks. - Question selection rules. - Randomization
settings. - Navigation rules. - Negative marking. - Submission rules. -
Result release policy. - Violation policy. - Status: draft, scheduled,
active, completed, archived.

### Results and reports

-   Attempt status.
-   Student identity.
-   Start and submission times.
-   Score and total marks.
-   MCQ and descriptive breakdown.
-   Suspensions and incidents.
-   Export to CSV.
-   Do not expose answer keys in reports available to students.

------------------------------------------------------------------------

## 13. Teacher dashboard and scanner requirements

The teacher experience must be optimized for phones and tablets.

### Teacher home

-   Assigned exams.
-   Exam status.
-   Batch and student counts.
-   Active, waiting, suspended, and submitted counts.

### Scanner

-   Camera permission explanation.
-   Rear-camera preference where supported.
-   Clear scanning frame.
-   Loading and validation states.
-   Success, expired-token, already-used, wrong-exam, and unauthorized
    states.
-   Torch control if supported by the scanning library/device.
-   Manual token fallback only if enabled.
-   No authorization without teacher confirmation.

### Student verification panel

Display only the information necessary for invigilation: - Student
name. - Student ID. - Batch. - Profile photo if institution has a
legitimate basis and it is available. - Exam name. - Current session
state. - Whether the QR token is valid. - Previous active-session
warning if applicable.

Buttons: - Authorize. - Cancel. - Suspend session, where permitted. -
Approve re-entry. - Reject re-entry.

All actions must call secure server endpoints and be audit-logged.

### Live monitoring

Show a searchable list of students with states: - Waiting for
authorization. - Authorized. - In progress. - Suspended. - Submitted. -
Disconnected/last heartbeat stale.

Provide filters and incident indicators. Do not overload the teacher
with false-positive alerts.

------------------------------------------------------------------------

## 14. Student interface and visual design

The student interface must be exceptionally clear because it is used
under examination pressure.

### Design direction

-   Modern, professional, calm, academic.
-   Light theme as the default.
-   Strong text contrast.
-   Minimal visual distractions.
-   Responsive layout for laptop and phone.
-   Large touch targets on mobile.
-   Readable typography.
-   Consistent spacing and restrained colors.
-   Avoid excessive gradients, glass effects, animations, or decorative
    cards.
-   Support keyboard navigation and accessible labels.

### Student dashboard

Show: - Welcome and student identity. - Upcoming exams. - Available
exams. - Completed exams. - Exam instructions and status. - Clear action
to open an eligible exam.

### QR check-in screen

Show: - Exam title. - Student name and ID. - Large QR code. - QR expiry
countdown. - Refresh QR action. - Status: waiting for teacher /
authorized / expired. - Clear instructions to show the QR to the
invigilator.

### Examination screen

Show: - Exam title. - Remaining time. - Question number and total. -
Progress indicator. - Question content. - Answer controls. -
Previous/Next navigation. - Save status. - Submit button with
confirmation. - Suspension/connection status when applicable.

Avoid displaying: - Correct answers. - Internal risk score. - Other
students' information. - Teacher-only notes. - Private incident details
beyond a clear explanation that the exam is paused.

### Suspension screen

Explain: - The examination is temporarily paused. - Answers already
saved are preserved. - The teacher has been notified. - The student
should remain seated and contact the invigilator. - The exam will resume
only after teacher authorization.

Do not expose technical stack traces or internal security data.

------------------------------------------------------------------------

## 15. Database design

Use PostgreSQL with UUID primary keys, foreign keys, indexes,
constraints, and timestamps. Adapt naming conventions consistently.

Suggested tables:

### `profiles`

-   `id` --- UUID matching Supabase Auth user ID.
-   `role` --- admin, teacher, student.
-   `full_name`.
-   `email` (or rely on Auth and expose a controlled profile field).
-   `is_active`.
-   `created_at`.
-   `updated_at`.

### `students`

-   `id`.
-   `profile_id` --- foreign key to profiles.
-   `student_number` --- unique.
-   `batch_id`.
-   `class_id`, optional.
-   `profile_photo_path`, optional.
-   `created_at`.

### `teachers`

-   `id`.
-   `profile_id`.
-   `employee_number`, optional and unique when present.
-   `created_at`.

### `batches`

-   `id`.
-   `name`.
-   `description`.
-   `is_active`.
-   timestamps.

### `subjects`

-   `id`.
-   `name`.
-   `code`, optional.
-   timestamps.

### `teacher_exam_assignments`

-   `id`.
-   `teacher_id`.
-   `exam_id`.
-   permissions or role within exam.
-   timestamps.

### `question_banks`

-   `id`.
-   `name`.
-   `subject_id`.
-   `description`.
-   `created_by`.
-   timestamps.

### `questions`

-   `id`.
-   `question_bank_id`.
-   `question_type`.
-   `prompt`.
-   `difficulty`.
-   `marks`.
-   `negative_marks`.
-   `content_json` for structured question content where appropriate.
-   `correct_answer_json` --- protected from student access.
-   `is_published`.
-   `created_by`.
-   timestamps.

### `question_options`

-   `id`.
-   `question_id`.
-   `option_text`.
-   `option_order`.
-   `is_correct` --- never expose to students.
-   timestamps.

### `exams`

-   `id`.
-   `title`.
-   `description`.
-   `subject_id`.
-   `question_bank_id`.
-   `duration_seconds`.
-   `available_from`.
-   `available_until`.
-   `total_marks`.
-   `passing_marks`.
-   `questions_to_select`.
-   `randomize_questions`.
-   `randomize_options`.
-   `allow_previous_navigation`.
-   `result_release_at`, optional.
-   `status`.
-   `violation_policy_json`.
-   `created_by`.
-   timestamps.

### `exam_batch_assignments`

-   `id`.
-   `exam_id`.
-   `batch_id`.

### `exam_student_assignments`

-   `id`.
-   `exam_id`.
-   `student_id`.

### `exam_sessions`

-   `id`.
-   `exam_id`.
-   `student_id`.
-   `status`.
-   `authorized_by`, nullable.
-   `authorized_at`, nullable.
-   `started_at`, nullable.
-   `ends_at`, nullable.
-   `submitted_at`, nullable.
-   `last_heartbeat_at`, nullable.
-   `suspension_reason`, nullable.
-   `suspended_at`, nullable.
-   `resumed_at`, nullable.
-   `created_at`.
-   `updated_at`.

Add a database constraint or transactional mechanism to prevent multiple
active sessions for the same student and exam.

### `qr_tokens`

-   `id`.
-   `exam_id`.
-   `student_id`.
-   `session_id`.
-   `token_hash`.
-   `purpose` --- initial authorization or re-entry.
-   `expires_at`.
-   `redeemed_at`, nullable.
-   `redeemed_by`, nullable.
-   `created_at`.

### `attempt_questions`

-   `id`.
-   `session_id`.
-   `question_id`.
-   `display_order`.
-   `option_order_json` --- per-attempt option order.
-   `marks`.
-   Unique constraint on session and question.

### `answers`

-   `id`.
-   `session_id`.
-   `question_id`.
-   `answer_json`.
-   `version`.
-   `saved_at`.
-   Unique constraint on session and question.

### `incidents`

-   `id`.
-   `session_id`.
-   `exam_id`.
-   `student_id`.
-   `event_type`.
-   `severity`.
-   `metadata_json` --- minimal, validated metadata.
-   `server_recorded_at`.
-   `review_status`.
-   `reviewed_by`, nullable.
-   `reviewed_at`, nullable.
-   `review_note`, nullable.

### `exam_results`

-   `id`.
-   `session_id`.
-   `student_id`.
-   `exam_id`.
-   `objective_marks`.
-   `descriptive_marks`, nullable until reviewed.
-   `total_marks`.
-   `result_status`.
-   `graded_at`, nullable.
-   `released_at`, nullable.

### `audit_logs`

-   `id`.
-   `actor_profile_id`.
-   `action`.
-   `entity_type`.
-   `entity_id`.
-   `metadata_json`.
-   `created_at`.

### Database security requirements

-   Enable RLS on tables exposed through Supabase APIs.
-   Students may read only their own profile, assignments, session,
    assigned question content, and their own answers.
-   Students must never read correct answer fields or other students'
    records.
-   Teachers may access only assigned exams and their relevant sessions.
-   Admin access must be explicitly checked.
-   Sensitive transitions should occur through trusted server functions
    or narrowly scoped database functions.
-   Never allow students to update their own role, exam status, marks,
    authorization status, deadline, or review outcome.
-   Test RLS using separate student, teacher, and admin accounts.

This is a logical schema specification. The implementation agent must
produce actual SQL migrations, indexes, constraints, and RLS policies
and test them.

------------------------------------------------------------------------

## 16. API and server-operation design

Create typed, validated server operations. Suggested endpoints:

``` text
POST /api/check-in/create
POST /api/qr/refresh
POST /api/teacher/qr/validate
POST /api/teacher/qr/authorize
POST /api/exams/[examId]/start
GET  /api/sessions/[sessionId]
POST /api/sessions/[sessionId]/heartbeat
POST /api/sessions/[sessionId]/incidents
PUT  /api/sessions/[sessionId]/answers/[questionId]
POST /api/sessions/[sessionId]/suspend
POST /api/sessions/[sessionId]/resume
POST /api/sessions/[sessionId]/submit
GET  /api/teacher/exams/[examId]/sessions
GET  /api/admin/exams/[examId]/results
```

These routes are illustrative. Use a consistent route convention and
avoid duplicate logic.

For every operation: - Authenticate the caller. - Check role and
resource assignment. - Validate request body with Zod. - Verify current
server-side state. - Apply the operation transactionally where needed. -
Return a typed response. - Record important audit events. - Avoid
leaking internal errors or secrets.

Make critical operations idempotent, particularly QR redemption, answer
saving, submission, suspension, and resumption.

------------------------------------------------------------------------

## 17. Security, privacy, and reliability requirements

### Authentication

-   Use Supabase Auth.
-   Use secure session handling and logout.
-   Add password reset flow.
-   Prevent inactive accounts from accessing the platform.
-   Apply role checks on server routes and database policies.

### Authorization

-   Never trust client-provided role, student ID, exam ID assignment,
    marks, or status.
-   Validate teacher-to-exam assignment.
-   Validate student-to-exam assignment.
-   Use least privilege.

### Data protection

-   Collect only data needed to conduct and review the examination.
-   Do not collect webcam, microphone, or screen recordings in the
    initial version.
-   Tell students what browser events are monitored.
-   Restrict incident access to authorized staff.
-   Define a retention policy with the institution.
-   Avoid storing sensitive information in logs.
-   Do not store passwords in application tables.

### Reliability

-   Use database transactions for critical state transitions.
-   Save answers frequently.
-   Use server timestamps.
-   Handle refresh, browser crash, and reconnect.
-   Prevent duplicate submissions.
-   Ensure a suspended session cannot continue sending answers.
-   Ensure a submitted session cannot be reopened through ordinary APIs.
-   Provide clear service outage messages.

### Abuse prevention

-   Rate-limit login, QR refresh, QR redemption, and incident endpoints.
-   Validate and limit payload sizes.
-   Sanitize rich text and render question content safely.
-   Use secure headers and appropriate CSRF protections where relevant.
-   Keep dependencies updated.
-   Never commit `.env` files.

------------------------------------------------------------------------

## 18. Performance and initial capacity target

Initial target: approximately 100 students assigned to an exam.

Design and test for: - 100 students checking in within a short period. -
100 active sessions. - Regular heartbeat traffic. - Frequent answer
saves. - Simultaneous exam submission. - Teacher dashboard updates. -
Reconnection after temporary network interruption.

Do not assume a free tier can handle this without testing. Measure: -
Database query latency. - Realtime connection limits. - API request
rate. - Function execution limits. - Database storage. - Hosting limits.

Use efficient queries and indexes. Avoid sending full question banks or
all session records repeatedly.

If free-tier limits are insufficient, document the bottleneck and
propose options before introducing costs.

------------------------------------------------------------------------

## 19. Exact implementation order

Follow this order. Do not start with decorative dashboard screens while
the core data model and security are missing.

### Phase 0 --- Repository inspection and planning

-   [ ] Inspect repository and existing code.
-   [ ] Identify package manager and framework versions.
-   [ ] Create `IMPLEMENTATION_PLAN.md`.
-   [ ] Create `.env.example`.
-   [ ] Document local setup and architecture.
-   [ ] Establish formatting, linting, and type-check scripts.

**Acceptance:** Project structure and plan are documented; existing work
is preserved.

### Phase 1 --- Foundation and authentication

-   [ ] Configure Next.js and TypeScript.
-   [ ] Configure Tailwind and reusable UI components.
-   [ ] Configure Supabase client/server utilities.
-   [ ] Configure environment validation.
-   [ ] Implement Supabase Auth.
-   [ ] Implement profiles and role model.
-   [ ] Implement protected routes and server-side role checks.
-   [ ] Add initial RLS migrations.
-   [ ] Create seed/development setup instructions.

**Acceptance:** Separate admin, teacher, and student test accounts can
sign in and access only permitted areas.

### Phase 2 --- Database and institution management

-   [ ] Create migrations for profiles, students, teachers, batches,
    subjects, and assignments.
-   [ ] Implement admin student CRUD.
-   [ ] Implement CSV import with validation and duplicate handling.
-   [ ] Implement teacher management.
-   [ ] Implement batch and subject management.
-   [ ] Add audit logging for administrative changes.
-   [ ] Test RLS and authorization.

**Acceptance:** Admin can manage institution records; other roles cannot
access unauthorized data.

### Phase 3 --- Question bank

-   [ ] Create question-bank CRUD.
-   [ ] Create MCQ question editor.
-   [ ] Create short/long text question editor.
-   [ ] Add question publishing and archiving.
-   [ ] Add marks and optional negative marks.
-   [ ] Keep answer keys protected.
-   [ ] Add question preview.
-   [ ] Test validation and permissions.

**Acceptance:** Admin can create and publish questions; students cannot
access answer keys.

### Phase 4 --- Exam creation and assignment

-   [ ] Create exam CRUD.
-   [ ] Configure schedule and duration.
-   [ ] Configure batch/student assignment.
-   [ ] Configure question selection.
-   [ ] Configure randomization.
-   [ ] Configure navigation and submission rules.
-   [ ] Configure violation policy.
-   [ ] Add exam status transitions.
-   [ ] Add teacher assignments.

**Acceptance:** Admin can schedule an exam and assign students and
invigilators.

### Phase 5 --- QR check-in and teacher scanner

-   [ ] Implement secure token generation and hashing.
-   [ ] Implement token expiry and single-use redemption.
-   [ ] Build student QR check-in screen.
-   [ ] Build teacher camera scanner.
-   [ ] Implement server-side token validation.
-   [ ] Build student identity confirmation panel.
-   [ ] Implement explicit teacher authorization.
-   [ ] Implement realtime authorization update.
-   [ ] Add manual fallback only if configured.
-   [ ] Test expired, reused, invalid, and wrong-exam tokens.

**Acceptance:** A teacher can scan and authorize only an eligible
student for an assigned exam.

### Phase 6 --- Examination engine

-   [ ] Implement attempt/session creation.
-   [ ] Implement server-side question selection.
-   [ ] Implement stable per-student question order.
-   [ ] Implement per-student option order.
-   [ ] Implement one-question-at-a-time interface.
-   [ ] Implement answer saving.
-   [ ] Implement save acknowledgements.
-   [ ] Implement server-authoritative timer.
-   [ ] Implement manual submission.
-   [ ] Implement automatic submission at deadline.
-   [ ] Implement server-side MCQ grading.
-   [ ] Test refresh and reconnect.

**Acceptance:** Students can complete an exam; answers persist; timers
cannot be reset by refreshing or changing device time.

### Phase 7 --- Browser monitoring and incidents

-   [ ] Implement fullscreen request after user interaction.
-   [ ] Monitor fullscreen exit.
-   [ ] Monitor page visibility changes.
-   [ ] Monitor focus changes cautiously.
-   [ ] Implement heartbeat.
-   [ ] Add debounce and rate limiting.
-   [ ] Store incidents server-side.
-   [ ] Implement configurable warning/suspension thresholds.
-   [ ] Build student warning screen.
-   [ ] Build teacher incident view.
-   [ ] Test false-positive and mobile behavior.

**Acceptance:** Observable events are recorded, and configured policies
are applied without claiming complete device lockdown.

### Phase 8 --- Suspension and re-entry

-   [ ] Implement server-controlled state machine.
-   [ ] Implement suspension.
-   [ ] Preserve answers and original deadline.
-   [ ] Notify teacher and student.
-   [ ] Implement re-entry QR token.
-   [ ] Implement teacher review and approval.
-   [ ] Resume the same attempt.
-   [ ] Reject answer changes while suspended.
-   [ ] Reject reopening submitted/expired attempts.
-   [ ] Audit-log every manual override.

**Acceptance:** Teacher can suspend and reauthorize a student without
losing saved answers or resetting the exam timer.

### Phase 9 --- Results and reporting

-   [ ] Build result calculation.
-   [ ] Add descriptive-answer review workflow.
-   [ ] Build student result page.
-   [ ] Add controlled result release.
-   [ ] Build admin result reports.
-   [ ] Add CSV export.
-   [ ] Add incident and audit-log reports.

**Acceptance:** Results are accurate, private, and released according to
exam settings.

### Phase 10 --- Quality, security, and deployment

-   [ ] Add unit tests for core business logic.
-   [ ] Add integration tests for QR and session transitions.
-   [ ] Add Playwright end-to-end tests.
-   [ ] Test with separate student/teacher/admin accounts.
-   [ ] Test RLS policies.
-   [ ] Test 100 simulated or real concurrent sessions as feasible.
-   [ ] Test mobile Chrome on Android.
-   [ ] Test Chrome on Windows.
-   [ ] Test Safari/WebKit behavior relevant to iPhone; Chrome on iOS
    uses Apple's WebKit engine.
-   [ ] Test network interruption and reconnection.
-   [ ] Test timer expiry and simultaneous submission.
-   [ ] Review accessibility and responsive layout.
-   [ ] Configure production environment variables.
-   [ ] Deploy to an approved free-tier host.
-   [ ] Document backup/export and incident response procedures.
-   [ ] Run a pilot with 5--10 students before a full examination.

**Acceptance:** A documented pilot can be completed without data loss or
unauthorized access.

------------------------------------------------------------------------

## 20. Testing scenarios that must pass

At minimum, test these scenarios:

1.  A student not assigned to an exam cannot obtain an eligible
    check-in.
2.  A teacher not assigned to an exam cannot authorize students for it.
3.  An expired QR token is rejected.
4.  A redeemed QR token cannot be reused.
5.  Two simultaneous redemption requests cannot both authorize the same
    token.
6.  A student cannot start before teacher authorization.
7.  A student cannot create a second active attempt for the same exam.
8.  Refreshing the exam page does not reset the timer or question order.
9.  Changing the device clock does not extend the exam.
10. A student cannot access another student's answers.
11. A student cannot retrieve correct answers through browser network
    requests.
12. A student cannot edit answers after suspension.
13. A student cannot edit answers after submission.
14. A suspended session preserves saved answers.
15. Teacher re-entry resumes the same session and original deadline.
16. A connection interruption does not automatically accuse the student
    of cheating.
17. A late answer after the deadline is rejected.
18. Repeated submission requests do not duplicate results.
19. A student cannot change their role or marks through client requests.
20. Teacher and admin actions are audit-logged.

------------------------------------------------------------------------

## 21. Final expected product

The finished product should feel like a complete educational examination
platform, not just a quiz page.

### Administrator experience

A polished dashboard to manage institution data, exams, questions,
assignments, results, incidents, and audit history.

### Teacher experience

A mobile-first dashboard where an invigilator selects an exam, scans
student QR codes, verifies identities, authorizes students, monitors
sessions, reviews alerts, and approves re-entry.

### Student experience

A simple portal where a student signs in, sees their exam, displays a QR
code, receives teacher authorization, reads instructions, takes a timed
examination, sees save status, and submits.

### Examination experience

-   Responsive on laptop and mobile.
-   Chrome-first.
-   One question at a time.
-   Randomized question and option order.
-   Server-controlled timer.
-   Automatic answer saving.
-   Fullscreen request and observable browser monitoring.
-   Clear warning and suspension states.
-   Teacher-controlled re-entry.
-   Reliable submission and results.

### Visual quality

Use a consistent design system: - Professional academic appearance. -
Light theme by default. - Clear typography and spacing. - Responsive
side navigation for admin/teacher dashboards. - Mobile bottom navigation
or compact menu where appropriate. - Accessible contrast and focus
indicators. - Consistent status badges. - Tables with search, filters,
and pagination. - Clear confirmation dialogs for destructive actions. -
Skeletons or loading indicators for asynchronous work. - No fake
statistics or placeholder actions presented as working functionality.

------------------------------------------------------------------------

## 22. Free-tier and cost policy

The initial goal is to avoid software expenditure.

Preferred choices: - Open-source packages. - Supabase free tier, subject
to its current limits. - Vercel free tier or another suitable free host,
subject to its terms. - GitHub free plan. - Browser camera APIs. - No
paid QR API. - No paid proctoring provider. - No mandatory commercial
lockdown software.

The coding agent must: - Avoid adding paid APIs by default. - Never
silently upgrade a service. - Document all free-tier limits and possible
future costs. - Avoid promising zero operating cost or guaranteed
availability. - Make local development possible without a paid
subscription wherever practical.

For production examinations, the institution must understand that
free-tier infrastructure may have usage limits, cold starts, quotas, and
weaker support guarantees. A backup plan is necessary.

------------------------------------------------------------------------

## 23. Required project documentation

Create and maintain these files:

``` text
README.md
IMPLEMENTATION_PLAN.md
ARCHITECTURE.md
DATABASE_SCHEMA.md
SECURITY.md
EXAM_WORKFLOW.md
DEPLOYMENT.md
TESTING.md
.env.example
```

Documentation must explain: - How to install dependencies. - How to
configure Supabase. - How to apply migrations. - How to create initial
admin access securely. - How to run locally. - How to run tests. - How
to deploy. - How to configure environment variables. - How QR
authorization works. - How exam sessions and states work. - What Chrome
monitoring can and cannot detect. - How to respond to a suspended
session. - Known limitations and free-tier constraints.

Do not include real secrets in documentation or source control.

------------------------------------------------------------------------

## 24. Final instructions and definition of done

The project is complete only when:

-   Admin, teacher, and student authentication works.
-   Role and resource authorization are enforced server-side and in RLS.
-   Admin can manage students, teachers, batches, questions, and exams.
-   Student QR codes are secure, short-lived, and single-use.
-   Teacher scanner can verify and authorize eligible students.
-   Students can complete timed examinations.
-   Questions and options are randomized per attempt and remain stable
    on refresh.
-   Answers are saved and recoverable.
-   Timer is server-authoritative.
-   Browser incidents are recorded honestly and reliably.
-   Configured suspension works.
-   Teacher can approve re-entry to the same attempt.
-   Results are calculated and protected.
-   Audit logs record sensitive administrative and teacher actions.
-   Core automated tests pass.
-   Mobile and desktop interfaces have been tested.
-   Deployment and setup documentation is complete.
-   Known limitations are clearly documented.

**Most important:** Build the secure, functional examination workflow
first. Do not spend time polishing a dashboard while QR authorization,
server-side session security, answer persistence, and the exam state
machine are incomplete.

The intended result is a dependable, affordable, Chrome-based
examination platform for a supervised educational institution, with
QR-based entry and practical anti-cheating controls---not a claim of
impossible-to-bypass device lockdown.


---

## 25. Mandatory build history and recovery log: `SPINE.md`

The coding agent must create and continuously maintain a root-level file named **`SPINE.md`**. This file is the project's chronological development record and recovery guide.

It is not optional documentation and must be updated throughout the entire project—not written only at the end.

### 25.1 Purpose

`SPINE.md` must let the project owner or a future coding agent understand, at any time:

- What was built most recently.
- What was built before it.
- Why each implementation decision was made.
- Which files, database migrations, routes, components, and services were created or changed.
- What problems or errors occurred.
- How each problem was investigated and resolved.
- Which tests were run and their results.
- What remains incomplete or is currently blocked.
- What the exact next development step should be.
- Which last-known-good checkpoint can be used to recover safely.

The file should provide enough context for a new Claude Code session to continue the project without guessing or repeating completed work.

### 25.2 Mandatory update rule

Update `SPINE.md` immediately after each meaningful implementation task or development milestone.

Do not wait until an entire phase is complete. For example, after implementing Supabase authentication, test it and record the result before moving on to role-based authorization.

Before ending a coding session, update the file with the current state, outstanding work, and exact next action.

If a task fails, record the failure and investigation before attempting a materially different solution. Once resolved, record the resolution and verification.

Never rewrite history to make the development process appear error-free. Preserve important failed attempts and explain why they were abandoned.

### 25.3 Required structure of `SPINE.md`

Create the file with this structure:

```markdown
# ExamLock — Development Spine

## 1. Project identity
- Project: ExamLock
- Specification: ExamLock_Product_Requirements_and_Technical_Specification.md
- Current overall status: Not started / In progress / Blocked / Complete
- Current phase:
- Current milestone:
- Last updated:
- Current branch:
- Last known-good commit/checkpoint:

## 2. Current project state
- What is working:
- What is partially working:
- What is not implemented:
- Known bugs:
- Current blockers:
- Important environment/setup notes (never include secrets):

## 3. Current next step
- Exact next task:
- Why this is next:
- Files or systems expected to change:
- Acceptance criteria:
- Tests required before marking complete:

## 4. Chronological development history

### Entry 001 — [YYYY-MM-DD] — [Short task title]
**Phase / milestone:**
**Objective:**
**Starting state:**
**Work completed:**
- ...
**Files created:**
- ...
**Files modified:**
- ...
**Database migrations or schema changes:**
- ...
**Problems encountered:**
- ...
**Investigation and root cause:**
- ...
**Solution implemented:**
- ...
**Verification performed:**
- Commands/tests run:
- Results:
- Manual checks:
**Remaining issues or limitations:**
- ...
**Checkpoint / commit:**
- ...
**Next step:**
- ...

Repeat this entry format for every meaningful task. Use sequential entry numbers and real dates. Do not reuse or silently remove entry numbers.

## 5. Failed attempts and lessons learned
For each meaningful failed approach, record:
- What was attempted.
- Why it was attempted.
- What failed and the observed error or behavior.
- Root cause, if known.
- Why the approach was abandoned or changed.
- The successful alternative, if resolved.
- Whether any cleanup is still required.

## 6. Decisions and rationale
Record important technical decisions, alternatives considered, and why the selected approach was chosen. Include changes to the original specification and the reason for each change.

## 7. Recovery and rollback guide
- Last known-good checkpoint:
- How to inspect the current Git diff:
- How to restore a specific file safely:
- How to revert a specific commit safely:
- Database migration rollback or forward-fix notes:
- Environment/configuration notes:
- Recovery warnings:

Never recommend destructive reset commands without first explaining their impact and checking whether uncommitted work or user data would be lost.

## 8. Open issues and technical debt
List each issue with:
- ID
- Description
- Severity
- Affected files/features
- Current status
- Proposed next action

## 9. Phase completion record
Track each phase from the product specification:
- Not started
- In progress
- Blocked
- Complete

A phase can be marked Complete only when its acceptance criteria and relevant tests have passed. Link the completion to the chronological entry that verifies it.
```

### 25.4 Rules for recording development work

For every meaningful task, the coding agent must:

1. Read the current `SPINE.md` before starting work.
2. Confirm the current phase, last completed step, open issues, and next step.
3. Inspect the relevant files and current Git status before making changes.
4. Make one coherent, reviewable implementation change at a time.
5. Run the relevant tests, linting, type checks, and build checks.
6. Record exactly what changed, including file paths and migration names.
7. Record the actual commands run and their results. Never invent successful test results.
8. Document problems, their root causes where known, and how they were solved.
9. Update the current state and next step.
10. Create a Git commit or another clearly identified checkpoint at meaningful stable milestones when Git is available and the working tree has been reviewed.

If Git is not initialized, ask before initializing it if doing so could affect existing repository conventions. Do not overwrite or discard existing user changes.

### 25.5 Recovery instructions for future coding sessions

When the project owner says any of the following:

- "Continue from SPINE.md."
- "What did we build last?"
- "Resume from the last completed step."
- "Go back to the last stable step."
- "Fix the problem recorded in SPINE.md."

The coding agent must:

1. Read the complete `SPINE.md`.
2. Inspect the current repository and Git status.
3. Compare the actual codebase with the last recorded checkpoint.
4. Identify the latest verified working milestone.
5. Explain any mismatch between the spine and the repository.
6. Propose a safe recovery or continuation point.
7. Never blindly delete, reset, or overwrite later work.
8. If rollback is requested, identify exactly what would be lost and obtain confirmation before destructive actions.
9. After recovery or continuation, update `SPINE.md` with the outcome.

The coding agent must use the actual repository state as evidence. `SPINE.md` is a development history and navigation guide, not proof that the current code still works.

### 25.6 Keep the spine useful and concise

- Record meaningful implementation work, not every trivial keystroke.
- Prefer exact file paths, migration names, commands, error messages, and test results.
- Link related entries by their entry numbers.
- Keep unresolved issues visible until verified as fixed.
- Mark assumptions as assumptions.
- Never include API keys, passwords, service-role keys, access tokens, or other secrets.
- Do not delete previous entries when requirements change; add a new decision or correction entry.

### 25.7 Acceptance criteria for the development spine

The development spine is correctly implemented only when:

- `SPINE.md` exists in the repository root.
- It is created before substantial application implementation begins.
- Every meaningful development milestone is recorded.
- Problems and their resolutions are documented honestly.
- The latest verified working checkpoint is identifiable.
- The current next step is always stated.
- A new coding session can use the file and repository state to continue safely.
- Recovery instructions avoid destructive actions without explicit confirmation.

**This file is a mandatory project artifact. Keep it updated until ExamLock is fully implemented, tested, deployed, and handed over.**

