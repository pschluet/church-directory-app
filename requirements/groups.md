# Overview
A "Groups" feature for the directory app that lets members form groups, post messages, share files, schedule events, and get notified about group activity.

# Types of Groups
There are 3 types of groups:
1. **Public Groups**: Anyone can create a public group. Anyone can join, and anyone can see its messages. A public group can be converted to Private or Secret, but only by its creator or a group admin.
2. **Private Groups**: Anyone can create a private group. Only invited or approved members can join. Only members can see the group's messages. Everyone else can still see that the group exists — its title, description, image, and member count — but not its member list or its messages. Non-members can request to join; a group admin must approve or deny the request.
3. **Secret Groups**: Anyone can create a secret group. Membership is invite-only. Nobody outside the group — not even the fact that it exists — is visible to non-members. A secret group can be converted to Private, but only by a group admin.

**Conversion rules:**
- A group can only move toward being more closed, with one exception: Secret groups can loosen to Private.
- Allowed: Public → Private, Public → Secret, Private → Secret, Secret → Private.
- Never allowed: converting any group back to Public, once it has been changed.
- When a group's visibility changes, existing members keep full access to the group's past history regardless of which direction the conversion went.

**Invites:** Inviting someone to a Private or Secret group adds them immediately — there's no invitation to accept, the invited person is a member as soon as they're invited. By default any member can send invites, but a group admin can restrict invite permission to admins only.

# Membership & Admins
- Only people who have an account in the app can be added to or invited into a group. People who exist only as directory entries, without a login, are not eligible for group membership.
- The group's creator becomes its first admin. A group can have multiple admins, and any admin can promote another member to admin.
- An admin cannot leave a group while they're the only admin — they must promote someone else to admin first.
- Group admins can:
  - Delete any post in the group
  - Remove any member from the group
  - Restrict posting to admins only
  - Restrict who can send invites
  - Restrict who can reply to posts
  - Restrict emoji reactions to admins only (off by default)
  - Promote or demote other admins
  - Change the group's visibility (subject to the conversion rules above)
  - Archive the group
- Any member can leave a group at any time, except for the sole-admin restriction above. When a member leaves or is removed, their past posts stay in the group, still attributed to them — they aren't deleted.
- Public groups can be freely joined and left. Rejoining a public group restores full visibility into its past history.
- Parish admins and super admins have the same abilities as a group admin in every group, including Secret groups and their messages — they can see and act in any group regardless of membership. Because this crosses a meaningful privacy boundary, the app discloses it clearly in the product (for example, a notice shown when creating or viewing a secret group that parish administrators are able to view it).
- There is currently no automatic age restriction on who can join a group — the directory doesn't reliably track ages, so this isn't enforced today. This is a known gap, flagged here as a future consideration rather than a current rule.

**Parish Wide groups:** A parish admin or super admin can mark a group Parish Wide when creating it, or convert an existing group. Group admins cannot.
- A Parish Wide group is always Public: there is no one to keep out, so Private and Secret make no sense for it. Only a Public group can be made Parish Wide, and it can't be changed to Private or Secret while it is.
- Every person in the directory who has an account is a member, including people who have been invited but haven't signed in yet. People without an account are not.
- Anyone who gets an account later is added automatically. Someone who moves to another parish leaves the old parish's Parish Wide groups and joins the new one's.
- Nobody can leave, and nobody can be removed, not even by a group admin or parish admin. Adding people and requesting to join are unavailable, since everyone is already in. Group admins can still promote and demote admins.
- A parish admin can turn it off again. Everyone stays a member, but people can then leave, and new accounts are no longer added.
- Archived groups can't be made Parish Wide, and an archived group no longer gains new members.

**Feedback channels:** A super admin can make any group a feedback channel, from its settings. Nobody else sees the setting, including parish admins and the group's own admins.
- In a feedback channel, a super admin reacting with 👀 to a message or reply sends the whole thread to Claude, which starts a Claude Code session that may open a pull request. Anyone else's 👀 is an ordinary reaction.
- Only threads started after the group became a feedback channel can be sent. Turning it off and on again starts that over.
- Reacting to a message that has already been sent does nothing; reacting to a newer reply starts another session with the whole thread. Taking 👀 back doesn't stop a session. After a failed send, taking it back and adding it again retries.
- A link to the session, or why it failed, appears in the thread for super admins only. It isn't a reply: it isn't counted, notified or emailed.
- Authors and people tagged with @ are sent as "Person 1", "Person 2" and so on. Photos and files are not sent, only mentioned. Events, sign-ups and polls can't be sent.
- The audit log records that something was sent and links to the message that was reacted to, without the session link or what the thread says. Any audit entry about a group post that hasn't been deleted links to it the same way; opening it still needs access to the group.
- Claude is given a link to that message and asked to put it in the description of any pull request it opens.

# Group Metadata
Groups have the following associated with them, shown on the groups page:
- Title
- Description
- Image

Tapping or clicking a group's title opens a modal showing:
- A searchable list of group members
- The group description
- The list of group admins
- For admins only, the admin settings panel described under Membership & Admins

For a Private group, non-members see the title, description, image, and a member count, but not the member list itself.

# Messaging
- Any member can post a message to the group.
- Senders can edit or delete their own posts. Edited posts show an "edited" indicator, and there's no time limit on how long after posting someone can edit.
- Deleting a post doesn't remove it from the thread entirely — it leaves a placeholder ("message deleted," or "event cancelled" for events) so replies underneath don't lose their context. Only the content is removed; the fact that something was posted there remains.
- Any member can reply to a post. Replies appear in an expandable thread under the original post. Replies are one level deep — you can reply to a top-level post, but you cannot reply to a reply.
- Messages support Slack-style formatting from the composer's **Aa** row: bold, italic, underline, strikethrough, links, and bulleted and numbered lists. It is stored as plain text with a small Markdown-like syntax (`app/src/lib/richText.ts`), so older plain messages read as they always did. Event descriptions stay plain text.
- Members can @ mention other members of the group, which notifies the person mentioned. You can only mention people who are already in the group.
- Members can type @everyone to mention every member of the group at once. It notifies everyone a mention would, including members set to "only when I'm mentioned"; members who turned the group's notifications off are not notified.
- Posts can include attachments: photos and documents (PDF, Word, Excel, PowerPoint, plain text, and CSV files). Video attachments are planned for a future phase and are not supported in this release. Each attachment is capped at 25MB. A PDF opens inside the app, and its links work there: a web, email or phone link opens outside the document, and a link to another page scrolls to it.
- **Reactions.** Members can react to any message, reply or event with an emoji, as in Slack:
  - Reactions show as small pills under the message, each with its emoji and a count. The ones you've added are highlighted; clicking a pill adds your reaction or, if it's already yours, takes it back. Hovering a pill names everyone who reacted ("You (click to remove), Ann Lee, and Bo Park reacted with :fire:"); on a touch screen, a long press on a pill lists them, with a tab per emoji.
  - The hover toolbar (and, on a touch screen, the long-press drawer) offers a few quick reactions — the ones the person has used most — and a full picker with search, categories and skin tones. The message bar has the same picker for putting an emoji in the text. A message that is only emoji (up to 23) is shown large.
  - Any member can react, even where only admins can post and reply, unless a group admin has restricted reactions to admins only. While that is on, reactions already there stay visible but other members can't add or remove any. Nobody can react in an archived group. A parish admin looking into a Private or Secret group they haven't joined can see reactions but not add them.
  - A message can carry at most 20 different emoji. A deleted message shows no reactions.
  - Reactions don't send notifications and don't count as unread activity, though they do appear live on an open page.
- A group's page has three tabs: Messages, Files, and Events. The Files and Events tabs are automatically populated from what's been posted in Messages, so members don't have to scroll back through the conversation to find a shared file or an upcoming event.
- **Events** are a special post type with:
  - A title (required)
  - A description (optional)
  - A date (required)
  - A start time (optional)
  - An end time (optional, and only allowed if a start time is set)
  - A location (optional)
  - Members can RSVP Yes, No, or Maybe, and optionally note how many guests they're bringing.
  - If an event's date, time, or location changes after people have RSVP'd, their RSVPs are kept and they're notified of the change.
  - Anyone can RSVP, or put a sign-up entry in, for a member of their own family -- including children with no account. The event's or sign-up's creator, the group's admins, and parish admins can RSVP or sign up anyone in the parish. The roster and the sign-up show who answered for someone else ("RSVP'd by …", "added by …"), and whoever could have made an entry can change or remove it.
  - The Events tab separates upcoming events from past events.
  - Anyone who can see an event can add it to their own calendar from the post's menu (the long-press drawer on a phone): it downloads an `.ics` file with the date, times, location and the event's link, which phones and computers offer to add to their calendar.
- **Polls** are another special post type, started from the message bar's **+** menu like an event:
  - A question (required) and 2 to 10 options, each different from the others.
  - The person starting the poll chooses whether people can pick one option or several.
  - Members vote by tapping an option. On a one-option poll, tapping a different option moves the vote and tapping your own choice again takes it back; on a several-options poll each option toggles on its own.
  - Results are always visible to everyone who can see the poll: each option shows a bar and the share of voters who picked it, and the results change live as people vote. Votes are not anonymous — "N people voted" opens who picked what.
  - Any member can vote, even where only admins can post, reply or react, but not in an archived group, and not a parish admin looking into a group they haven't joined.
  - A poll cannot be edited once posted, since changing an option would change what people voted for. It can be deleted, which leaves a "Poll deleted" placeholder.

# Reporting & Moderation
- Any member who can see a post can report it for review. This includes a parish admin viewing inside a Secret group, consistent with their broader visibility into every group.
- A report can include an optional note explaining why it was submitted. Reports are sent to both that group's admins and the parish administrators.
- A person can only have one open report on a given post at a time — they can't submit duplicate reports against the same post while one is still pending. They can report it again once their earlier report has been resolved.
- Resolving a report means either dismissing it or removing the reported post; either way, the report is closed. The person who filed the report is not told who resolved it or what the outcome was — this keeps moderation decisions separate from interpersonal conflict.
- Reports are retained even if the reported post is later deleted, preserving a record of what happened.

# Member Guidelines
- Before using any groups page, a member must agree to the parish's group guidelines in a pop-up that cannot be dismissed. They tick "I have read and agree" and press Agree, or press "Not now" to go back home.
- Agreement is saved on the member's account, so it carries across devices, and is recorded in the audit log.
- The guidelines are versioned (`GROUP_GUIDELINES_VERSION` in `api/src/types.ts`). Changing the version asks everyone to agree again.
- The server enforces this too: every `/api/groups` route that creates, updates or deletes returns 403 until the account has agreed to the current version.

# Notifications
- Notifications are delivered in-app (a badge/bell) and as web push notifications to a member's device. Email and text message notifications are not part of this release.
- Members can set notification preferences on a per-group basis: notify on all new posts, notify only when they're @ mentioned, or don't notify at all.
- Notification content never reveals the message itself — this matters especially for Secret groups. A notification only indicates that there's new activity and roughly how much, not what was said.
- An open group page is live: new posts, replies, edits, deletions and RSVPs from other members appear within a couple of seconds without any action, and the Messages tab shows who else is typing ("Ann is typing…", "Several people are typing…"). There is no refresh button. Live updates only run while the page is open and visible; coming back to a hidden tab catches up straight away.

# Retention
- Posts and their attachments are automatically and permanently removed 5 years after they were posted. This is a hard deletion with no way to recover the content afterward, and no individual warning is given beforehand.
- A thread — the original post plus its replies — stays alive as long as any reply within it is still inside the 5-year window. A post that keeps getting replies won't disappear out from under an active conversation; the whole thread is only removed once it has gone quiet for 5+ years.
- For events, the 5-year retention clock starts after the event date, not the post date, so a far-future event scheduled today won't be deleted before it happens.
- Reports, mentions, reactions, RSVPs, and poll votes tied to a post are removed along with it.

# Considerations for a Future Revision
- There's no way today to report content with full anonymity assurance. The UI doesn't disclose who filed a report, but a resolving admin could, in some cases, infer who it was from context.
- There's no mechanism for a group to export or archive its content before the 5-year retention deadline removes it.

- Make a search bar on the groups page to search by group name
- Allow users to pin groups on the groups page (those groups are then shown at the top)
- The group photo cropper aspect ration should match what's displayed on the groups page.
- Add the ability to delete a group photo from the group settings page.
- On the groups page, when the window is 927 wide, if a group has a picture, the group card extends below the end of the browser screen on this mac.
- On mobile, the "LEAVE" button in the group should stay on the same line as the group title until it absolutely has to flow to the next line in order to fit both.
- On the files tab in a group, if the whole filename doesn't fit, wrap it to the next line so you can see the whole filename.
- On an individual groups page, if there's a photo, the group messages extend beyond past the bottom of the screen, and I can't scroll to see them.
- On an event, when an individual RSVPs yes, they should be able to state how many guests. Then, all others should be able to see (maybe via a modal) what all the RSVPs are and, for the yes RSVPs, how many guests each person is bringing. There should also be a total listed that indicates the overall total and the total member/guest counts

TODO
- On the settings page, add a section for groups notifications. It should enable you to set the default for all groups (all messages, only mentions, or none). On individual group settings, you should be able to set exceptions (notification settings different from the default that are specific for that group). On the settings page, it should show a list of the exceptions, and you should be able to delete that exception (then the notification settings for that group go back to the default). You should also be able to change that exception's settings right from the settings page.
- Clicking on user names, user profile photos or profile photo placeholders, or @ mentions in the posts of a group page should link to that user's user page in the app.
- @ mentions should be editable when editing a post
- Location (on events) should be a google maps powered auto-complete like the address on a user (only if maps is turned on in the church's settings)
- Streamline the groups posts page to make it more streamlined. The UI to write messages should be on the bottom with just a message bar and a + icon to add attachments. Messages should be displayed most recent on the bottom. Users can scroll up to see past messages. Messages should be paginated. When you scroll up to the end of a page, it should auto load the next page. Make the UI more like Slack. Also, we don't need a box around every message/post.
- The group search should have higlighting like the other searches in the app.
- Make the pin icon (for pinning groups) look more like a pin. The top part (above the horizontal crossbar) should be wider.
- Don't show the group photo on the individual group's page. Only on the page that shows all the groups.

- The group description should be editable.
- If the group description is long, the description should only show a preview on the group's page with the option to expand so it doesn't take up too much of the messages space.
- On the group settings page, when you click the 3 dots button next to a group member's name, the modal is hidden. Fix this.
- The group messages/posts must be realtime. When one user posts a message, it should be immediately visible to everyone (like Slack). The messages page should also indicate when another user (or potentially multiple users) are typing (like Slack).
- Update the groups page so more groups fit at once: one line per group with no box around it. Show the group type as a padlock (gray unlocked for Public, locked for Private, red locked for Secret) and the member count as a people icon with the number. Do not show the description on this page, and remove group photos entirely.
