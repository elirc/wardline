# 5. Lock the provider to book, and keep clinic hours as local time

Status: accepted

## Context

Two receptionists and a patient on the portal can all want the same slot at the same moment.
Some sessions take several patients at once: a vaccination clinic may see four per slot. The
clinics are in different time zones, and most of them change their clocks twice a year.

## Options for preventing double-booking

1. **Check, then insert.** Two requests can both pass the check.
2. **An exclusion constraint** on provider and time range. The database guarantees it, but it
   allows exactly one booking per range and cannot count to four.
3. **Serializable transactions.** Correct, and callers must retry when one is aborted.
4. **Lock the provider's row, count the overlaps, then insert.**

## Decision

Option 4. `reserveSlot` runs inside the caller's transaction. It takes `FOR NO KEY UPDATE` on
the provider row, compares overlapping appointments with the session's capacity, and then
writes. Every path that creates or moves an appointment goes through it.

A move between two providers locks both, lower ID first, and then the row of the appointment
that moves. Nothing asks for a provider's lock while it holds an appointment's row, so two
moves that cross wait for each other and neither is stopped as a deadlock.

For time:

- Appointments are stored as UTC moments.
- Availability is stored as weekday and local time, and `packages/time` turns it into moments
  for a given date in the clinic's zone.
- When clocks go forward, slots that start in the missing hour or would run into it are not
  offered. When they go back, the repeated hour is offered once.
- A day starts at its first midnight, so no moment falls between two days.
- Reminder times are worked out on the clinic's calendar, not by subtracting 24 hours.

## Consequences

- Bookings for one provider queue behind each other. Each holds the lock for milliseconds, and
  bookings for different providers do not wait.
- The rule depends on every path using `reserveSlot`. A lint rule refuses any other insert in
  the API, and a reserved slot is filled once, in its own transaction. Raw SQL and other
  programs are not stopped.
- Time code has one home, with tests on both clock changes in more than one zone.
