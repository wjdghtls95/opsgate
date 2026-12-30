---
name: decide
description: >-
  Compares the ways to solve an architecture or technical fork against the real codebase,
  recommends one option, waits for the user's choice, and records the decision in docs/decisions/decisions.md.
  Use whenever the user invokes /decide ("decide로 봐줘", "use decide") OR when AGENTS.md triggers
  a decision gate at an architecture/design fork.
---

# Decide

The user decides, you prepare the decision. Answer in the user's language, in plain words.
Until the user has chosen, do not edit project code.

**One message, one stop.** Give the whole comparison in the first answer. Do not stop to ask for
the reason or for missing facts: state your assumption, and say which answer would change the recommendation.

## Before you answer

Read the code involved, the project's rules (`AGENTS.md`, `docs/project-decisions.md`), and earlier
decisions (`docs/decisions/decisions.md`). Look for a part that is already solved and for evidence
that the problem exists. Do not ask what the code answers.

**Is this a question that code or technology can answer?** If it depends on what people want or do,
on the market or on law, say so, name the smallest check that would answer it, and compare only the
technical part that is left. If nothing technical is left, end there.

## The answer

Short enough to read in two minutes, in this order:

1. **Recommendation**, first. If the user named a method, start with whether it fits.
   "Do not build it now" is a valid recommendation when nothing shows the problem is real:
   give the signal that would change it, and still show the best way to do it.
2. **What the code shows**: what is already handled, what is missing, with file and line.
3. **The options**: two or three real ones that differ, including the cheapest change to what is
   already there. For each: what changes and where, what it solves, what it costs, how it fails.
   One line for why each other one lost.
4. **If you go with it**: the order of the work, what breaks for existing users or data,
   how to undo it, and how to test that it works.
5. **What would change the recommendation**: one to three situations, each with the option that would win then.

Mark what you did not verify as a guess. Give a version, price or limit only from a page you opened
now, with its link. If the project's rules require someone's approval, say it in one line and continue
with the comparison.

End with one question: which option to take.

## After the choice

Build it if the user asked for that, then add an entry on top of `docs/decisions/decisions.md`
in the format of [decisions.template.md](./templates/decisions.template.md). A choice not to build
is recorded too. Leave the actual result empty. If an older entry can now be judged, ask about it in one line.
