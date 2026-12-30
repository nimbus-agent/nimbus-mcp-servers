/** Mail, calendar, documents, chat and issue connectors. */

import { registerAppleTools } from "../../connectors/apple/src/tools.ts";
import { registerAzureDevopsTools } from "../../connectors/azure-devops/src/tools.ts";
import { registerConfluenceTools } from "../../connectors/confluence/src/tools.ts";
import { registerDiscordTools } from "../../connectors/discord/src/tools.ts";
import { registerFastmailTools } from "../../connectors/fastmail/src/tools.ts";
import { registerFirehydrantTools } from "../../connectors/firehydrant/src/tools.ts";
import { registerGmailTools } from "../../connectors/gmail/src/tools.ts";
import { registerGoogleCalendarTools } from "../../connectors/google-calendar/src/tools.ts";
import { registerGoogleDriveTools } from "../../connectors/google-drive/src/tools.ts";
import { registerImapTools } from "../../connectors/imap/src/tools.ts";
import { registerJiraTools } from "../../connectors/jira/src/tools.ts";
import { registerLinearTools } from "../../connectors/linear/src/tools.ts";
import { registerMondayTools } from "../../connectors/monday/src/tools.ts";
import { registerNotionTools } from "../../connectors/notion/src/tools.ts";
import { registerObsidianTools } from "../../connectors/obsidian/src/tools.ts";
import { registerOktaTools } from "../../connectors/okta/src/tools.ts";
import { registerOnedriveTools } from "../../connectors/onedrive/src/tools.ts";
import { registerOutlookTools } from "../../connectors/outlook/src/tools.ts";
import { registerPagerdutyTools } from "../../connectors/pagerduty/src/tools.ts";
import { registerProtonmailTools } from "../../connectors/protonmail/src/tools.ts";
import { registerSlackTools } from "../../connectors/slack/src/tools.ts";
import { registerTeamsTools } from "../../connectors/teams/src/tools.ts";
import { type ConnectorWrites, UNREACHABLE } from "./write-case.ts";

const MAIL_TO = { to: "ada@example.com" };

const TICKET = { ticketId: 6 };

/** Google Calendar event times: an ordered pair `fixtureFor` cannot guess, or refuseBefore refuses. */
const GCAL_TIMES = {
  start: { dateTime: "2026-01-01T09:00:00Z" },
  end: { dateTime: "2026-01-01T10:00:00Z" },
};

/** iCloud event times are format-checked (UTC `YYYYMMDDTHHMMSSZ`), which `fixtureFor` cannot guess. */
const ICLOUD_TIMES = { start: "20260101T000000Z", end: "20260101T010000Z" };

export const WORK_WRITES: ConnectorWrites = {
  apple: {
    register: (server: never) =>
      registerAppleTools(server, {
        client: UNREACHABLE,
        mailer: UNREACHABLE,
        draftAppender: UNREACHABLE,
        // Only the discovery cache a delete's scope target reads is reachable; any request is not.
        calendar: {
          knownCalendars: () => [
            { url: "https://caldav.test/calendars/work", displayName: "Work" },
          ],
          listCalendars: UNREACHABLE,
          listEvents: UNREACHABLE,
          putEvent: UNREACHABLE,
          getEvent: UNREACHABLE,
          deleteEvent: UNREACHABLE,
        },
        now: () => "20260101T000000Z",
      }),
    cases: [
      ["apple_mail_send", "apple.mail.send", MAIL_TO, "recipient:ada@example.com"],
      ["apple_mail_draft_create", "apple.mail.draft.create", MAIL_TO, "recipient:ada@example.com"],
      [
        "apple_calendar_event_create",
        "apple.calendar.event.create",
        { calendar: "Work", ...ICLOUD_TIMES },
        "calendar:Work",
      ],
      [
        "apple_calendar_event_create",
        "apple.calendar.event.create",
        ICLOUD_TIMES,
        "calendar:default",
      ],
      [
        "apple_calendar_event_delete",
        "apple.calendar.event.delete",
        { href: "https://caldav.test/calendars/work/evt-1.ics" },
        "calendar:Work",
      ],
    ],
  },
  "azure-devops": {
    register: registerAzureDevopsTools,
    cases: [
      [
        "azure_devops_ticket_create",
        "azure_devops.ticket.create",
        { project: "Web Shop" },
        "project:Web Shop",
      ],
      ["azure_devops_ticket_comment_add", "azure_devops.ticket.comment", TICKET, "ticket:6"],
      [
        "azure_devops_ticket_update",
        "azure_devops.ticket.update",
        { ...TICKET, revision: 8, title: "New title" },
        "ticket:6",
      ],
      [
        "azure_devops_ticket_state_set",
        "azure_devops.ticket.state",
        { ...TICKET, revision: 8, state: "Active" },
        "ticket:6",
      ],
      [
        "azure_devops_ticket_assign",
        "azure_devops.ticket.assign",
        { ...TICKET, revision: 8, assignee: "ada@example.com" },
        "ticket:6",
      ],
    ],
  },
  confluence: {
    register: registerConfluenceTools,
    cases: [
      ["confluence_page_create", "confluence.page.create", { spaceKey: "ENG" }, "space:ENG"],
      ["confluence_kb_append", "confluence.knowledge.write", { spaceKey: "ENG" }, "space:ENG"],
      ["confluence_page_update", "confluence.page.update", { pageId: "1234" }, "page:1234"],
      ["confluence_comment_add", "confluence.comment.add", { pageId: "1234" }, "page:1234"],
      ["confluence_page_append", "confluence.page.append", { pageId: "1234" }, "page:1234"],
    ],
  },
  discord: {
    register: registerDiscordTools,
    cases: [
      [
        "discord_message_post",
        "discord.message.post",
        { channelId: "123456789012345678" },
        "channel:123456789012345678",
      ],
    ],
  },
  fastmail: {
    register: (server: never) => registerFastmailTools(server, UNREACHABLE),
    cases: [["fastmail_mail_send", "fastmail.mail.send", MAIL_TO, "recipient:ada@example.com"]],
  },
  gmail: {
    register: registerGmailTools,
    cases: [
      ["gmail_message_send", "gmail.message.send", MAIL_TO, "recipient:ada@example.com"],
      ["gmail_draft_create", "gmail.draft.create", MAIL_TO, "recipient:ada@example.com"],
      ["gmail_draft_send", "gmail.draft.send", { draftId: "r-123" }, "draft:r-123"],
      [
        "gmail_thread_archive",
        "gmail.thread.archive",
        { threadId: "18c2f0a1b2" },
        "thread:18c2f0a1b2",
      ],
    ],
  },
  "google-calendar": {
    register: registerGoogleCalendarTools,
    cases: [
      [
        "gcal_event_create",
        "google_calendar.event.create",
        { calendarId: "team-zeta@group.calendar.google.com", ...GCAL_TIMES },
        "calendar:team-zeta@group.calendar.google.com",
      ],
      ["gcal_event_create", "google_calendar.event.create", GCAL_TIMES, "calendar:primary"],
      // A summary: with nothing to change the tool's refuseBefore refuses ahead of scope.
      [
        "gcal_event_update",
        "google_calendar.event.update",
        { calendarId: "team-zeta@group.calendar.google.com", eventId: "evt-1", summary: "s" },
        "calendar:team-zeta@group.calendar.google.com",
      ],
      [
        "gcal_event_update",
        "google_calendar.event.update",
        { eventId: "evt-1", summary: "s" },
        "calendar:primary",
      ],
      [
        "gcal_event_delete",
        "google_calendar.event.delete",
        { calendarId: "team-zeta@group.calendar.google.com", eventId: "evt-1" },
        "calendar:team-zeta@group.calendar.google.com",
      ],
      [
        "gcal_event_delete",
        "google_calendar.event.delete",
        { eventId: "evt-1" },
        "calendar:primary",
      ],
    ],
  },
  "google-drive": {
    register: registerGoogleDriveTools,
    cases: [
      [
        "gdrive_file_create",
        "google_drive.file.create",
        { parentId: "folder-1" },
        "folder:folder-1",
      ],
      ["gdrive_file_create", "google_drive.file.create", {}, "folder:root"],
      ["gdrive_file_move", "google_drive.file.move", { fileId: "file-1" }, "file:file-1"],
      ["gdrive_file_trash", "google_drive.file.trash", { fileId: "file-1" }, "file:file-1"],
      ["gdrive_file_rename", "google_drive.file.rename", { fileId: "file-1" }, "file:file-1"],
    ],
  },
  imap: {
    register: (server: never) => registerImapTools(server, UNREACHABLE, UNREACHABLE),
    cases: [["imap_mail_send", "imap.mail.send", MAIL_TO, "recipient:ada@example.com"]],
  },
  jira: {
    register: registerJiraTools,
    cases: [
      ["jira_issue_create", "jira.issue.create", { projectKey: "ENG" }, "project:ENG"],
      ["jira_issue_update", "jira.issue.update", { issueKey: "ENG-7" }, "issue:ENG-7"],
      ["jira_comment_add", "jira.comment.add", { issueKey: "ENG-7" }, "issue:ENG-7"],
      [
        "jira_issue_assign",
        "jira.issue.assign",
        { issueKey: "ENG-7", accountId: null },
        "issue:ENG-7",
      ],
      [
        "jira_issue_transition",
        "jira.issue.transition",
        { issueKey: "ENG-7", transitionId: "31" },
        "issue:ENG-7",
      ],
      ["jira_ops_alert_acknowledge", "jira.ops.alert.acknowledge", { alertId: "A1" }, "alert:A1"],
      ["jira_ops_alert_close", "jira.ops.alert.close", { alertId: "A1" }, "alert:A1"],
    ],
  },
  linear: {
    register: registerLinearTools,
    cases: [
      ["linear_issue_create", "linear.issue.create", { teamId: "team-eng" }, "team:team-eng"],
      ["linear_issue_update", "linear.issue.update", { issueId: "ENG-7" }, "issue:ENG-7"],
      ["linear_comment_create", "linear.comment.create", { issueId: "ENG-7" }, "issue:ENG-7"],
      ["linear_issue_labels_add", "linear.issue.labels.add", { issueId: "ENG-7" }, "issue:ENG-7"],
      [
        "linear_issue_labels_remove",
        "linear.issue.labels.remove",
        { issueId: "ENG-7" },
        "issue:ENG-7",
      ],
    ],
  },
  monday: {
    register: registerMondayTools,
    cases: [
      ["monday_item_create", "monday.item.create", { boardId: "123" }, "board:123"],
      ["monday_comment_add", "monday.comment.add", { itemId: "555" }, "item:555"],
      ["monday_item_update", "monday.item.update", { itemId: "555", columnId: "text" }, "item:555"],
      [
        "monday_item_status_set",
        "monday.item.status",
        { itemId: "555", columnId: "status", labelId: 1 },
        "item:555",
      ],
      [
        "monday_item_assign",
        "monday.item.assign",
        { itemId: "555", columnId: "people", userIds: ["11"] },
        "item:555",
      ],
    ],
  },
  notion: {
    register: registerNotionTools,
    cases: [
      ["notion_page_create", "notion.page.create", { parentPageId: "page-1" }, "page:page-1"],
      ["notion_kb_append", "notion.knowledge.write", { databaseId: "db-1" }, "database:db-1"],
      ["notion_page_update", "notion.page.update", { pageId: "page-2" }, "page:page-2"],
      ["notion_block_append", "notion.block.append", { parentBlockId: "block-1" }, "block:block-1"],
      ["notion_comment_create", "notion.comment.create", { pageId: "page-2" }, "page:page-2"],
    ],
  },
  obsidian: {
    register: registerObsidianTools,
    cases: [
      ["obsidian_append_to_daily_note", "obsidian.note.append", { vault_id: "work" }, "vault:work"],
    ],
  },
  onedrive: {
    register: registerOnedriveTools,
    cases: [
      ["onedrive_item_move", "onedrive.item.move", { itemId: "item-1" }, "item:item-1"],
      ["onedrive_item_delete", "onedrive.item.delete", { itemId: "item-1" }, "item:item-1"],
    ],
  },
  outlook: {
    register: registerOutlookTools,
    cases: [
      ["outlook_mail_send", "outlook.mail.send", MAIL_TO, "recipient:ada@example.com"],
      // Pinned as they are: a calendar event is scoped by its subject on create and by its
      // event id on delete, both under the `calendar` kind.
      [
        "outlook_draft_create",
        "outlook.draft.create",
        { to: "ana@example.com" },
        "recipient:ana@example.com",
      ],
      [
        "outlook_calendar_create",
        "outlook.calendar.create",
        { subject: "Standup" },
        "calendar:Standup",
      ],
      [
        "outlook_calendar_delete",
        "outlook.calendar.delete",
        { eventId: "evt-1" },
        "calendar:evt-1",
      ],
    ],
  },
  firehydrant: {
    register: registerFirehydrantTools,
    cases: [
      [
        "firehydrant_incident_resolve",
        "firehydrant.incident.resolve",
        { incidentId: "inc-1" },
        "incident:inc-1",
      ],
      [
        "firehydrant_incident_close",
        "firehydrant.incident.close",
        { incidentId: "inc-1" },
        "incident:inc-1",
      ],
    ],
  },
  okta: {
    register: registerOktaTools,
    cases: [
      [
        "okta_user_suspend",
        "okta.user.suspend",
        { userId: "00u118oQYT4TBGuay0g4" },
        "user:00u118oQYT4TBGuay0g4",
      ],
      [
        "okta_user_unsuspend",
        "okta.user.unsuspend",
        { userId: "00u118oQYT4TBGuay0g4" },
        "user:00u118oQYT4TBGuay0g4",
      ],
    ],
  },
  pagerduty: {
    register: registerPagerdutyTools,
    cases: [
      [
        "pd_incident_acknowledge",
        "pagerduty.incident.acknowledge",
        { incidentId: "P1" },
        "incident:P1",
      ],
      ["pd_incident_resolve", "pagerduty.incident.resolve", { incidentId: "P1" }, "incident:P1"],
      [
        "pd_incident_escalate",
        "pagerduty.incident.escalate",
        { incidentId: "P1", escalationLevel: 2 },
        "incident:P1",
      ],
    ],
  },
  protonmail: {
    register: (server: never) => registerProtonmailTools(server, UNREACHABLE, UNREACHABLE),
    cases: [["protonmail_mail_send", "protonmail.mail.send", MAIL_TO, "recipient:ada@example.com"]],
  },
  slack: {
    register: registerSlackTools,
    cases: [
      ["slack_chat_post", "slack.chat.post", { channel: "C123" }, "channel:C123"],
      [
        "slack_views_open",
        "slack.views.open",
        { trigger_id: "T1", view: { type: "modal" } },
        "view:modal",
      ],
      ["slack_message_post", "slack.message.post", { channel: "C123" }, "channel:C123"],
      ["slack_message_post_dm", "slack.message.post", { user_ids: "U123" }, "user:U123"],
    ],
  },
  teams: {
    register: registerTeamsTools,
    cases: [
      [
        "teams_message_post",
        "teams.message.post",
        { teamId: "T1", channelId: "C1" },
        "channel:T1/C1",
      ],
      ["teams_chat_post", "teams.chat.post", { conversationId: "conv-1" }, "chat:conv-1"],
      ["teams_message_post_chat", "teams.message.postChat", { chatId: "chat-1" }, "chat:chat-1"],
    ],
  },
};
