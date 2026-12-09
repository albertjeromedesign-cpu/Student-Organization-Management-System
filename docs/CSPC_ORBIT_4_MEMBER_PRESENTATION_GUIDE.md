# CSPC ORBIT - Four-Member Presentation Script

**Project:** CSPC ORBIT - Student Organization Management System | **Format:** Natural Taglish script with demonstration cues

Use the **[SAY]** lines as a ready-to-present base. Presenters may adjust small phrases to sound natural, but keep the implementation details accurate. Replace bracketed name prompts before presenting.

> **Project status:** The README describes CSPC ORBIT as a proposed academic project. Do not present it as an officially endorsed CSPC institutional service unless formal authorization exists.

## Presentation Overview

| Member | Section | Main topics | Demonstration responsibility |
|---|---|---|---|
| 1 | Introduction and project overview | Problem, purpose, users, three areas and technology stack | Public landing page |
| 2 | Student experience | Dashboard, organization discovery, membership, activities, My Events, notifications and check-in | Student account |
| 3 | Organization management | Workspace, posts, membership, President Authority, events and attendance | Organization workspace and attendance session |
| 4 | Administration, security and conclusion | Admin dashboard, users, organization/year records, database, audit and security | System Administrator pages and closing |

## Suggested Presentation Duration

- **Member 1:** 2-3 minutes
- **Member 2:** 2-3 minutes
- **Member 3:** 2-3 minutes
- **Member 4:** 2-3 minutes
- **Panel questions:** Allow extra time after the demo.

The demo cues are short prompts, not extra paragraphs to memorize. Say the related lines first, then perform the on-screen action while the audience follows.

## Member 1 - Introduction and Project Overview

### [SAY] Opening and project purpose

“Magandang araw po sa ating panel and everyone. Kami po ang Group [group name]. I am [Member 1 name], kasama ko sina [Member 2], [Member 3], and [Member 4]. Today, ipi-present po namin ang CSPC ORBIT, or Student Organization Management System.

“Nagsimula ang project sa isang practical na concern: organization details, activities, at coordination ay puwedeng kalat-kalat sa iba't ibang channels. Ang goal ng ORBIT ay magbigay ng isang web application kung saan mas madaling mag-discover ng organizations and events, at may structured tools ang authorized members at administrators para sa supported organization workflows.

“May three main areas ang system. Una, ang Student Portal para sa discovery at participation. Pangalawa, ang Organization Workspace para sa authorized organization work. Pangatlo, ang System Administration area para sa system-level accounts, organizations, academic years, and audit records.

“Ang intended users ay students, active organization members or officers, at System Administrators. Importanteng linawin na proposed academic project po ito; hindi namin ito ipinapakilala bilang officially endorsed college service.”

### [DEMO CUE: What to show on screen - public landing page]

- **Open:** `/`
- **Show:** The public home page and navigation links for Organizations and Events & Activities.
- **Say while showing:** “Dito nagsisimula ang public discovery. Para sa personal actions at management features, mag-sign in muna gamit ang account na may tamang access.”

### [SAY] Technology overview

“Quick overview sa technology: Node.js ang runtime, Express ang nagha-handle ng web routes, EJS ang ginagamit para buuin ang pages, at MySQL ang database. Gumagamit din ng CSS at browser-side JavaScript para sa styling at interactive controls. Ipapakita ni Member 2 kung ano ang experience mula sa student side.”

### [HANDOFF]

“Para makita natin kung paano ito ginagamit ng students, ipapasa ko na kay Member 2.”

### [REMINDER]

- Keep the introduction short; huwag munang i-demo ang student workflow.
- Do not describe CSPC ORBIT as an official institutional service.

## Member 2 - Student Experience and Features

### [SAY] Sign-in and dashboard

“Magandang araw po. Ako naman si [Member 2 name], at ipapakita ko ang student experience.

“Pagkatapos mag-sign in gamit ang student account, mapupunta tayo sa Student Dashboard. Makikita rito ang summary ng organizations, My Events, at unread notifications. May upcoming events at recent updates din, kaya mabilis makita ng student ang mga relevant na activity niya.

“Public pages tulad ng organization directory at activities ay puwedeng i-browse, pero kailangan ng authenticated account para sa personal actions gaya ng application, registration, at profile updates.”

### [DEMO CUE: What to show on screen - student sign-in and dashboard]

- **Open:** `/login`, then sign in using a prepared test student account; continue to `/student/dashboard`.
- **Show:** My Organizations, My Events, unread notification count, and upcoming events.
- **Audience should observe:** Dashboard information is connected to the signed-in student's own activity.

### [SAY] Organization discovery and membership

“Sa `/student/organizations`, puwedeng mag-browse ng organizations at buksan ang profile ng isang organization. Makikita rito ang Posts, About Organization, Events, Officers, at available Organization Documents.

“Magkaiba ang Follow at Join. Kapag nag-Follow, sinusundan lang ng student ang updates ng organization; hindi pa siya member. Kapag nag-Join, membership application ang isinusumite. Kailangan open ang applications at pasok ang student sa eligibility ng organization. May organizations na open sa all students, at may settings na department-specific.

“Hindi automatic membership ang application. Nagsu-submit ito bilang pending, tapos authorized organization reviewers ang nag-a-approve o nagre-reject. Kapag approved, ina-activate ang membership at nilalagyan ng available position assignment para sa active academic year.”

### [DEMO CUE: What to show on screen - organization profile and Join]

- **Open:** `/student/organizations`, then a prepared profile at `/student/organizations/:id`.
- **Show:** The profile tabs and the separate Follow and Join Organization actions.
- **If safe demo data is prepared:** Open the Join dialog, then show the existing application status at `/student/membership-applications`. Do not submit a request to a real organization during the presentation.

### [SAY] Activities, My Events, notifications and attendance

“Sa `/student/activities`, searchable at filterable ang published activities. Sa event details, puwedeng mag-register or mark as Interested kung available ang action. Makikita sa My Events kung Registered, Interested, or Attended ang status, kasama ang attendance details kapag meron.

“May Notifications page din para sa organization, event, at account updates. For QR attendance, kapag may open attendance session, puwedeng gamitin ang phone camera o built-in scanner. Iche-check ng system ang account at session. Lalabas muna ang confirmation; after i-confirm, saka mase-save ang check-in. Kung required ang event registration, kailangan active registration din.”

### [DEMO CUE: What to show on screen - activity and participation]

- **Open:** `/student/activities`, then a prepared published event.
- **Show:** Event details, registration or interest action, then `/student/participation` (My Events).
- **Optional:** Open `/student/notifications` and point out unread/read status.

### [DEMO CUE: What to show on screen - student QR scanner]

- **Open:** A prepared event detail page with attendance enabled.
- **Show:** The “Scan attendance QR code” control only if camera access and a safe open demo session are ready.
- **Observe:** The check-in goes through a confirmation page; it is not silently recorded by simply viewing the QR link.
- **Fallback:** If no QR session is prepared, explain the confirmation step without claiming a check-in happened.

### [HANDOFF]

“Ipinakita natin ang student side mula discovery hanggang participation. Next, si Member 3 naman ang magpapakita ng tools para sa authorized organization members.”

### [REMINDER]

- Following is not the same as membership.
- A submitted application is pending until reviewed.
- Use a prepared test account; huwag magpakita ng personal account details.

## Member 3 - Organization Management and Officer Features

### [SAY] Workspace, posts and membership

“Ako naman si [Member 3 name]. Ngayon, lilipat tayo sa organization side.

“Ang Organization Workspace ay para sa users na may tamang active membership, current academic-year assignment, at permissions. Naka-scope ang access sa specific organization, kaya hindi ibig sabihin na may access ka sa isang organization ay may access ka na rin sa iba.

“Sa workspace dashboard, makikita ang organization summary at upcoming activities. Sa Posts, puwedeng mag-share at mag-manage ng organization updates; puwedeng may text at photo attachments. Sa Org. Directory at Membership Applications, authorized users can review member information and handle eligible applications.”

### [DEMO CUE: What to show on screen - organization workspace]

- **Open:** `/organizations/:organizationId/workspace` using a prepared organization account.
- **Show:** Organization name, dashboard summary, and the navigation for Posts, Org. Directory, Events and other available modules.
- **Then open:** `/organizations/:organizationId/posts` or `/organizations/:organizationId/members`.
- **Audience should observe:** The workspace is organization-specific and the visible modules depend on permissions.

### [SAY] Positions and President Authority

“Ang officer positions ay naka-record ayon sa organization at academic year. Iba ang organization position sa system role: halimbawa, ang title na ‘President’ sa isang directory ay hindi automatic na nagbibigay ng President Authority.

“Ang President Authority ay explicit designation na ginagawa ng authorized System Administrator para sa particular na organization at academic year. Kapag active at valid ang designation, kasama ang required active membership at year-specific assignment, nagbibigay ito ng effective organization-level permissions sa scope na iyon. Hindi nito binibigyan ang user ng System Administrator access, at hindi ito nagbibigay ng access sa ibang organization.”

### [DEMO CUE: What to show on screen - officers and authority scope]

- **Show:** The Officers section on the prepared organization profile at `/student/organizations/:id`, or a prepared annual member directory.
- **Explain:** The list shows year-specific office assignments; the position title alone is not the authority check.
- **Handoff:** The actual designation and officer-assignment controls are in the System Administrator's organization/year management pages. Member 4 can show those controls without repeating this workspace tour.

### [SAY] Events and attendance management

“Para sa events, authorized members can create and manage events according to their assigned permissions. Ang published event sa current workflow ay kailangan ng valid supporting document from Organization Documents.

“Kung enabled ang attendance, ang authorized event manager ay magbubukas ng attendance session at magge-generate ng QR code. I-scan ito ng student at magko-confirm ng check-in. Sa Manage Attendance page, makikita ang session status at recent check-ins; may attendance reports at exports din. Kaya may separate na steps para sa event registration at actual attendance.”

### [DEMO CUE: What to show on screen - event attendance management]

- **Open:** `/organizations/:organizationId/events/:eventId/attendance` for a prepared event.
- **Show:** Attendance schedule/session status, QR controls, recent check-ins and report/export controls.
- **Use:** An already-open demo session if possible. Do not open or close a session for a real event.
- **Optional two-account demo:** Keep a test organizer and student account in separate browser profiles; scan and confirm only if the event data is safe to use.

### [HANDOFF]

“That covers the organization workflows and attendance. Para sa system-wide administration, access control, at database overview, si Member 4 naman.”

### [REMINDER]

- Workspace access is checked server-side and scoped by organization, membership, academic year and permissions.
- President Authority is explicit; it is not inferred from a title.
- Do not claim that a QR scan alone confirms attendance; the student must confirm the check-in.

## Member 4 - System Administration, Security and Conclusion

### [SAY] Administration and database

“Ako si [Member 4 name], at ako naman ang magpapakita ng System Administrator side.

“Sa `/admin`, may system snapshot para makita ang totals ng users, organizations, at events, users by college department, at recent audit activity. Sa admin pages, ang authorized administrators ay may supported tools para mag-manage ng user accounts, organizations, academic years, positions, officer assignments, at permission settings.

“Dito rin ginagawa ang explicit President Authority designation. Pinipili ito sa isang organization at academic year, at kailangan ng active member at valid year assignment. Hindi ito kapalit ng System Administrator role.

“Sa database, MySQL ang nagtatago ng related records. Halimbawa, ang `users`, `roles`, at `user_roles` ang nag-uugnay ng accounts sa system roles. Ang `organizations` at `organization_members` naman ang nagli-link ng users sa organizations. Ang `organization_year_catalog`, `organization_year_positions`, at `organization_year_members` ang nagre-record ng annual positions at assignments. Para sa events, may `events`, `event_registrations`, `event_interests`, attendance sessions, QR tokens, at attendance records. May `notifications`, `organization_posts`, `sessions`, at `audit_logs` din.”

### [DEMO CUE: What to show on screen - system admin dashboard]

- **Open:** `/admin` using a prepared System Administrator account.
- **Show:** System snapshot, college-department chart, recent audit activity and available quick actions.

### [DEMO CUE: What to show on screen - users and annual officer directory]

- **Open:** `/admin/users` for user management, or `/admin/organizations` and a prepared organization.
- **For position assignments:** Open the organization's Manage Members page at `/admin/organizations/:orgId/members`; show the selected academic year and officer directory.
- **For President Authority:** Point out the designation control only if a safe prepared organization and year are available. Do not change or revoke a real designation.

### [SAY] Security and limitations

“May server-side authentication at authorization checks ang protected routes; hindi lang pagtatago ng buttons sa screen. Ang passwords ay hina-hash gamit ang bcrypt. Server-side ang sessions, normally backed by MySQL. May CSRF protection ang state-changing forms, at may rate limits sa login at registration. Gumagamit din ang application ng security middleware at organization-scoped permission checks.

“May optional Google sign-in route, pero available lang iyon kung kumpleto at working ang OAuth configuration sa environment. Hindi namin ito ia-announce bilang active feature kung hindi pa ito na-test sa demo setup.

“Para sa limitations: walang separate proposal-approval workflow o finance ledger sa current implementation. Hindi rin configured ang automated institutional email or student-ID verification at email/SMS delivery. Possible future work iyon kung available ang official integrations at approved requirements.”

### [DEMO CUE: What to show on screen - audit logs]

- **Open:** `/admin/audit-logs` only if the prepared account has permission.
- **Show:** A few prepared administrative/security records and their action/time/context.
- **Explain:** Audit Logs are a reviewable activity history, not live monitoring or advanced analytics.

### [SAY] Closing

“Sa kabuuan, pinagdurugtong ng CSPC ORBIT ang student discovery and participation, organization workflows, at system administration. Ang access ay nakabatay sa account, organization, academic year, at permissions para mas structured ang paggamit. Maraming salamat po sa pakikinig. Handa na po kaming sagutin ang inyong mga tanong.”

### [REMINDER]

- Audit Logs are not a live monitoring dashboard.
- Explain only supported account, organization and permission controls.
- Do not claim proposals, finance, institutional verification or email/SMS are working features.

## Panel Q&A - Suggested Taglish Answers

### 1. What problem does CSPC ORBIT solve?

“Ang goal nito ay bawasan ang fragmented na organization information at coordination. May iisang place ang students para maghanap ng organizations at activities, habang may protected workflows para sa organization at system administrators.”

### 2. Why did you choose this technology stack?

“Node.js at Express ang nagha-handle ng server at routes, EJS naman ang nagre-render ng pages, at MySQL ang nag-uugnay ng records. Practical fit siya sa application dahil maraming forms at related data workflows, habang JavaScript at CSS ang nagbibigay ng browser interactions.”

### 3. What is the difference between a System Role and an Organization Position?

“Ang System Role ay account-level category gaya ng student, organization_member, o system_admin. Ang Organization Position ay office sa isang organization at academic year. Magkaiba sila, at hindi automatic na nagbibigay ng global access ang position title.”

### 4. What is the difference between Follow and Join?

“Ang Follow ay para makatanggap o sumubaybay sa organization updates. Ang Join naman ay pag-submit ng membership application. Following does not make someone an active member.”

### 5. How does membership approval work?

“Dapat open ang applications at eligible ang student. Nagsu-submit siya ng application, then authorized organization reviewers ang nag-a-approve o nagre-reject. Kapag approved, ina-activate ang membership at nirerecord ang available position assignment sa active academic year.”

### 6. What is President Authority?

“Isa itong explicit designation ng authorized System Administrator para sa particular na organization at academic year. Kapag valid ang active designation at pasok ang membership at assignment checks, nagbibigay ito ng organization-level permissions sa scope na iyon. Hindi ito system admin access, at hindi ito nakukuha sa title na ‘President’ lang.”

### 7. How does QR attendance work?

“Magbubukas muna ng attendance session ang authorized manager at gagawa ng QR code. I-scan ito ng active student, then iko-confirm niya ang check-in. If required ang event registration, kailangan registered din siya. Pagkatapos ng confirmation, mase-save ang attendance record.”

### 8. How do you protect user accounts and data?

“Bcrypt ang gamit sa password hashing; may server-side session at route authorization checks. May CSRF protection para sa state-changing forms at rate limiting sa login at registration. Tinitingnan din sa server kung may access ang user sa specific organization at action.”

### 9. What makes CSPC ORBIT different from a simple organization directory?

“Hindi lang siya listahan ng organizations. May student actions gaya ng follow, application, event registration at attendance; may organization workspace; at may System Administrator tools at audit records.”

### 10. What features are not yet implemented?

“Sa current implementation, walang separate proposal approval workflow at finance ledger. Hindi configured ang institutional email/student-ID verification at email/SMS delivery. Hindi namin ito iko-claim na available; kailangan pa ng approved requirements at integrations.”

## Final Presentation Checklist

- [ ] Palitan ang `[Member ... name]` at `[group name]` prompts.
- [ ] Gumamit ng test accounts para sa student, organization member at System Administrator.
- [ ] Tiyaking tumatakbo ang demo server at MySQL at tama ang demo data/academic year.
- [ ] Ihanda ang organization na may active membership, current-year assignment at sample posts.
- [ ] Ihanda ang published event at supporting document kung ipapakita ang event workflow.
- [ ] Ihanda ang safe attendance session/QR; test camera access in advance kung gagamitin ang built-in scanner.
- [ ] Gumamit ng separate browser profiles kung magpapalit-palit ng roles o magde-demo ng check-in.
- [ ] I-verify na may access ang admin account sa pages na ipapakita, lalo na ang Audit Logs.
- [ ] Huwag magpakita ng password, personal student information o private tokens.
- [ ] Huwag gumawa ng destructive changes sa real organization habang nagpe-present.
- [ ] Maghanda ng verbal fallback kung unavailable ang login, database o demo record.
