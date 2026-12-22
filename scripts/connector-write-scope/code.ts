/** Code hosting, CI and code-scanning connectors. */

import { registerBitbucketTools } from "../../connectors/bitbucket/src/tools.ts";
import { registerBitriseTools } from "../../connectors/bitrise/src/tools.ts";
import { registerCircleciTools } from "../../connectors/circleci/src/tools.ts";
import { registerCodemagicTools } from "../../connectors/codemagic/src/tools.ts";
import { registerGitguardianTools } from "../../connectors/gitguardian/src/tools.ts";
import { registerGithubTools } from "../../connectors/github/src/tools.ts";
import { registerGithubActionsTools } from "../../connectors/github-actions/src/tools.ts";
import { registerGitlabTools } from "../../connectors/gitlab/src/tools.ts";
import { registerJenkinsTools } from "../../connectors/jenkins/src/tools.ts";
import { registerSemgrepTools } from "../../connectors/semgrep/src/tools.ts";
import { registerSonarqubeTools } from "../../connectors/sonarqube/src/tools.ts";
import { registerTestflightTools } from "../../connectors/testflight/src/tools.ts";
import type { ConnectorWrites, WriteCase } from "./write-case.ts";

/**
 * A repo no tool source may contain as a literal: a scope target hard-coded to a "typical" repo
 * (acme/api, group/repo) must fail here, not coincide with the fixture and pass.
 */
const GITHUB_REPO = { owner: "zeta-labs", repo: "quokka" };

export const CODE_WRITES: ConnectorWrites = {
  bitbucket: {
    register: registerBitbucketTools,
    cases: [
      ["bitbucket_pr_merge", "bitbucket.pr.merge", { repoFull: "acme/api" }, "repo:acme/api"],
      [
        "bitbucket_pr_comment_create",
        "bitbucket.pr.comment.create",
        { repoFull: "acme/api" },
        "repo:acme/api",
      ],
    ],
  },
  circleci: {
    register: registerCircleciTools,
    cases: [
      [
        "circleci_pipeline_trigger",
        "circleci.pipeline.trigger",
        { projectSlug: "gh/acme/api" },
        "project:gh/acme/api",
      ],
      [
        "circleci_job_cancel",
        "circleci.job.cancel",
        { projectSlug: "gh/acme/api" },
        "project:gh/acme/api",
      ],
    ],
  },
  gitguardian: {
    register: registerGitguardianTools,
    // `fixtureFor` would pick RESOLVED, which is refused without secret_revoked.
    cases: [
      [
        "gitguardian_incident_set_status",
        "gitguardian.incident.set_status",
        { id: 4242, status: "RESOLVED", secret_revoked: true },
        "incident:4242",
      ],
    ],
  },
  github: {
    register: registerGithubTools,
    cases: [
      ["github_issue_create", "github.issue.create", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_pr_merge", "github.pr.merge", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_pr_close", "github.pr.close", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_branch_delete", "github.branch.delete", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_tag_create", "github.tag.create", GITHUB_REPO, "repo:zeta-labs/quokka"],
      [
        "github_issue_comment_create",
        "github.issue.comment.create",
        GITHUB_REPO,
        "repo:zeta-labs/quokka",
      ],
      ["github_issue_labels_add", "github.issue.labels.add", GITHUB_REPO, "repo:zeta-labs/quokka"],
      [
        "github_issue_assignees_add",
        "github.issue.assignees.add",
        GITHUB_REPO,
        "repo:zeta-labs/quokka",
      ],
      ["github_issue_state_set", "github.issue.state.set", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_branch_create", "github.branch.create", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_pr_create", "github.pr.create", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_pr_update", "github.pr.update", GITHUB_REPO, "repo:zeta-labs/quokka"],
      [
        "github_issue_labels_remove",
        "github.issue.labels.remove",
        GITHUB_REPO,
        "repo:zeta-labs/quokka",
      ],
      [
        "github_issue_assignees_remove",
        "github.issue.assignees.remove",
        GITHUB_REPO,
        "repo:zeta-labs/quokka",
      ],
      // A title: with neither title nor body the tool's refuseBefore refuses ahead of scope.
      [
        "github_issue_update",
        "github.issue.update",
        { ...GITHUB_REPO, title: "t" },
        "repo:zeta-labs/quokka",
      ],
      ["github_pr_review_create", "github.pr.review.create", GITHUB_REPO, "repo:zeta-labs/quokka"],
      [
        "github_file_commit",
        "github.file.commit",
        {
          ...GITHUB_REPO,
          files: [{ path: "a.txt", content: "x" }],
          expectedHeadSha: "a".repeat(40),
        },
        "repo:zeta-labs/quokka",
      ],
    ],
  },
  "github-actions": {
    register: registerGithubActionsTools,
    cases: [
      ["gha_run_trigger", "github_actions.run.trigger", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["gha_run_cancel", "github_actions.run.cancel", GITHUB_REPO, "repo:zeta-labs/quokka"],
    ],
  },
  gitlab: {
    register: registerGitlabTools,
    cases: [
      [
        "gitlab_mr_merge",
        "gitlab.mr.merge",
        { projectPath: "zeta-group/quokka" },
        "repo:zeta-group/quokka",
      ],
      [
        "gitlab_pipeline_retry",
        "gitlab.pipeline.retry",
        { projectPath: "zeta-group/quokka" },
        "repo:zeta-group/quokka",
      ],
      [
        "gitlab_pipeline_cancel",
        "gitlab.pipeline.cancel",
        { projectPath: "zeta-group/quokka" },
        "repo:zeta-group/quokka",
      ],
      [
        "gitlab_branch_create",
        "gitlab.branch.create",
        { projectPath: "zeta-group/quokka" },
        "repo:zeta-group/quokka",
      ],
      [
        "gitlab_mr_create",
        "gitlab.mr.create",
        { projectPath: "zeta-group/quokka" },
        "repo:zeta-group/quokka",
      ],
      [
        "gitlab_mr_update",
        "gitlab.mr.update",
        { projectPath: "zeta-group/quokka" },
        "repo:zeta-group/quokka",
      ],
      [
        "gitlab_commit_create",
        "gitlab.commit.create",
        {
          projectPath: "zeta-group/quokka",
          files: [{ path: "a.txt", content: "x" }],
          expectedHeadSha: "a".repeat(40),
        },
        "repo:zeta-group/quokka",
      ],
      ...(
        [
          ["gitlab_issue_create", "gitlab.issue.create"],
          ["gitlab_issue_note_create", "gitlab.issue.note.create"],
          ["gitlab_mr_note_create", "gitlab.mr.note.create"],
          ["gitlab_issue_labels_add", "gitlab.issue.labels.add"],
          ["gitlab_issue_assignees_add", "gitlab.issue.assignees.add"],
          ["gitlab_issue_state_set", "gitlab.issue.state.set"],
          ["gitlab_issue_labels_remove", "gitlab.issue.labels.remove"],
          ["gitlab_issue_assignees_remove", "gitlab.issue.assignees.remove"],
        ] as const
      ).map(
        ([tool, mutates]): WriteCase => [
          tool,
          mutates,
          { projectPath: "zeta-group/quokka" },
          "repo:zeta-group/quokka",
        ],
      ),
      // A title: with neither title nor description the tool's refuseBefore refuses ahead of scope.
      [
        "gitlab_issue_update",
        "gitlab.issue.update",
        { projectPath: "zeta-group/quokka", title: "t" },
        "repo:zeta-group/quokka",
      ],
    ],
  },
  jenkins: {
    register: registerJenkinsTools,
    cases: [
      [
        "jenkins_build_trigger",
        "jenkins.build.trigger",
        { jobName: "web/deploy" },
        "job:web/deploy",
      ],
      ["jenkins_build_abort", "jenkins.build.abort", { jobName: "web/deploy" }, "job:web/deploy"],
    ],
  },
  semgrep: {
    register: registerSemgrepTools,
    // A leading-zero string, because the scope target is the normalized id (102, not "00102").
    cases: [
      [
        "semgrep_finding_triage",
        "semgrep.finding.triage",
        { findingId: "00102", state: "reviewing" },
        "finding:102",
      ],
    ],
  },
  sonarqube: {
    register: registerSonarqubeTools,
    // `fixtureFor` would pick the first enum value: REVIEWED is invalid without a resolution, so the
    // hotspot fixture names both.
    cases: [
      [
        "sonarqube_issue_transition",
        "sonarqube.issue.transition",
        { issueKey: "AX1", transition: "accept" },
        "issue:AX1",
      ],
      [
        "sonarqube_hotspot_review",
        "sonarqube.hotspot.change_status",
        { hotspotKey: "HS1", status: "REVIEWED", resolution: "SAFE" },
        "hotspot:HS1",
      ],
    ],
  },
  bitrise: {
    register: registerBitriseTools,
    cases: [["bitrise_build_trigger", "bitrise.build.trigger", { appSlug: "app-z" }, "app:app-z"]],
  },
  codemagic: {
    register: registerCodemagicTools,
    cases: [
      ["codemagic_build_trigger", "codemagic.build.trigger", { appId: "app_z" }, "app:app_z"],
    ],
  },
  testflight: {
    register: registerTestflightTools,
    cases: [
      [
        "testflight_build_distribute",
        "testflight.build.distribute",
        { appId: "app-z" },
        "app:app-z",
      ],
    ],
  },
};
