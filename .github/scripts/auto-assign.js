'use strict';

// Auto-assignment of pull requests and their linked issues.
// Pure functions only: the workflow fetches data from GitHub and passes it in.
// Node 20+, no dependencies.

const { parseReferences } = require('./issue-gate.js');

const MARKER = '<!-- auto-assign -->';

// Issue numbers of this repository that the pull request closes (GitHub's
// closingIssuesReferences, [{ number, repo }]) or references with `Refs`.
function linkedIssues({ body, closing = [], repo }) {
  const closes = closing
    .filter((c) => c.repo && repo && c.repo.toLowerCase() === repo.toLowerCase())
    .map((c) => Number(c.number));
  return [...new Set([...closes, ...parseReferences(body, repo).refs])];
}

function isBot({ login = '', type } = {}) {
  return type === 'Bot' || login.endsWith('[bot]');
}

// issues: { [number]: { state, assignees: string[] } | null } (null = not an issue).
// An existing assignee is never replaced.
function plan({ author, prAssignees, issues }) {
  const assign = [];
  const conflicts = [];
  for (const [key, issue] of Object.entries(issues)) {
    if (!issue || issue.state !== 'open') continue;
    const number = Number(key);
    if (issue.assignees.length === 0) {
      assign.push(number);
    } else if (!issue.assignees.some((a) => a.toLowerCase() === author.toLowerCase())) {
      conflicts.push({ number, assignees: issue.assignees });
    }
  }
  return { assignPr: prAssignees.length === 0, assign, conflicts };
}

function conflictComment(conflicts) {
  if (conflicts.length === 0) return null;
  const lines = conflicts.map(
    (c) => `- #${c.number} is assigned to ${c.assignees.map((a) => `@${a}`).join(', ')}`,
  );
  return (
    `${MARKER}\n### Someone else is assigned\n\n${lines.join('\n')}\n\n` +
    'Assignments were left unchanged. Coordinate with them before continuing.'
  );
}

// Decides whether to create, update, delete, or skip the sticky conflict comment.
function commentAction(comments, conflicts) {
  const existing = (comments || []).find(
    (c) =>
      c.user &&
      c.user.login === 'github-actions[bot]' &&
      c.body &&
      c.body.includes(MARKER),
  );
  const body = conflictComment(conflicts);
  if (body && existing) return { action: 'update', commentId: existing.id, body };
  if (body) return { action: 'create', body };
  if (existing) return { action: 'delete', commentId: existing.id };
  return { action: 'none' };
}

module.exports = { MARKER, linkedIssues, isBot, plan, conflictComment, commentAction };
