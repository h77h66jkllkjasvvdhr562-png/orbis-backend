# One memory for what has been said

Every content defect found today has the same shape: the generator had no memory of
what it had already said, to whom, or by whom. Each fix so far has been a small
memory bolted on where the symptom appeared, which is why the same defect came back
one level up each time.

| Defect | Where it showed | What was added |
| --- | --- | --- |
| A reply echoed its parent | `commentary.compose` | a four-word run check in `generate.js` |
| A thread ignored the exchange before it | `messagesTx` | nothing yet |
| The writer re-issued batch one | my own batches | a six-word run check in the suite |
| Two authors wrote the same sentence | the post drawer | `bodyOwner`, one call site |
| A comment line repeated under four posts | the comment drawer | `globalCommentUses` |

This document is the plan for replacing the five local memories with one.

## The module

`scripts/content/said.js`, three verbs, one registry keyed by `(kind, scope)`:

```
take(kind, scope, candidate) -> boolean   // may this be said here?
used(kind, scope) -> string[]             // what has been said in this scope
owner(kind, text) -> string | null        // who said this, anywhere
```

- `kind` is one of `body`, `comment`, `reply`, `exchange`, `premise`.
- `scope` is the thing the sentence belongs to: a post id, a thread id, a comment
  id, or `author:<id>` for anything an author has already said.
- The registry keeps, per entry, the text, its normalised form (digits folded,
  mentions stripped), the author, and the scope it was used in. That is enough to
  answer all four questions the defects asked.

## The four call sites

1. **Post bodies** (`generate.js`, the body sweep): `take('body', 'author:'+id, candidate)`
   refuses a body another author has used and allows a repeat by the same author.
2. **Post comments** (the sheet drawer): `take('comment', postId, candidate)` replaces
   `perPostBodies` and `globalCommentUses` with one call that knows both scopes.
3. **Replies**: `take('reply', parentId, candidate)` refuses a line that shares a
   four-word run with its parent — the check that currently lives inline.
4. **DM exchanges** (`messagesTx`): `take('exchange', threadId, candidate)` refuses an
   exchange that does not reference the previous one, which is the fix the thread
   defect needs.

## A note on checks that pass anything

Six checks today passed while being blind, and every one failed the same way: it
operated on a representation that no longer carried the thing it was checking. `\w`
does not match Arabic letters. A field read from the export that the export does not
carry compares nothing. Counting only tails misses a body line repeated under a
frame. A vocative test that reads the wrong author field reports 506. A coverage
test run against a stale copy of the file reports 22%. And a seam check run on a
string after its line breaks had been joined found no seams because there were none
left to find. Before trusting a new check, make it fail on purpose.

## How it is proven

Not by the suite going green. By taking each of the four defects, removing the
registry call for it, and watching the specific check fail, the way the like-route
predicate was proven to bite. Four defects, four failures, four restores.

## Cost

Half a day to a day: one new module, four call sites rewritten onto it, and the
existing tests as the proof. Scheduled after a bundle because it touches every path
that currently passes.
