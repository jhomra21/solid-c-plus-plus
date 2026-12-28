/**
 * `bun run test:e2e` (D-68): every E2E file, those that can share the machine in parallel, then the others one at a time with
 * nothing next to them. `bun test tools/e2e/<file>` still runs one file on its own.
 *
 * Ways this can fail, written before the code (D-18), and what stops each:
 *
 *  1. A test file is in neither group and never runs (new, renamed, in a subfolder) -> the files are found on disk by the names
 *     bun itself takes for tests, and every file that is not listed runs in parallel.
 *  2. A listed file was renamed or deleted, so its new name runs beside the others and nobody notices -> an entry with no file fails.
 *  3. A file runs twice, because a path given to bun is a substring filter that also matches another file -> every file is passed
 *     as a `./` path, which bun takes as that one file.
 *  4. A failure in one group is lost because the other passes, or the second group never runs after a failure -> both always run,
 *     and either one failing, crashing or being killed fails the command.
 *  5. A group with no files starts `bun test` with no paths, which runs the whole repository -> an empty group is not started.
 *  6. Two files write the same path and one deletes or overwrites what the other is reading -> each file writes into its own folder.
 *  7. A file that measures time, CPU, memory, frames or wake-ups, sends real input or counts on its window runs beside others ->
 *     it is listed below, with the reason.
 */
