import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runApiContractScenario } from "./harness/scenarios.mjs";

const reservationId = "507f1f77bcf86cd799439011";
const secondId = "507f1f77bcf86cd799439012";

// Runs the Rust CLI against test/harness (the scenario of the former
// test/fixtures/api-command-runtime.mjs): a valid cached Open API token and
// `{ ok: true }` for every Open API request.
async function run(t, args) {
  const result = await runApiContractScenario(t, args);
  const { trace } = result;
  assert.deepEqual(trace.writes, [], "commands must not mutate local or shared token caches");
  assert.doesNotMatch(result.stdout + result.stderr, /fake-openapi-token/);
  return result;
}

function contract(name, args, path, params = {}, body, method = body === undefined ? "GET" : "POST") {
  test(name, async (t) => {
    const result = await run(t, args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.trace.requests.length, 1, "exactly one mocked API request");
    const request = result.trace.requests[0];
    const url = new URL(request.url);
    assert.equal(url.origin, "https://open-api.guesty.com");
    assert.equal(url.pathname, path);
    assert.equal(request.method, method);
    const expected = Object.entries(params).flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map((item) => [key, String(item)]));
    assert.deepEqual([...url.searchParams].sort(), expected.sort(), "query names, serialization, and values match the published API contract");
    assert.deepEqual(request.body === undefined ? undefined : JSON.parse(request.body), body);
    assert.deepEqual(JSON.parse(result.stdout), { ok: true });
  });
}

function invalid(name, args, message) {
  test(name, async (t) => {
    const result = await run(t, args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.deepEqual(result.trace.requests, [], "invalid inputs must fail before network activity");
    assert.equal(result.trace.tokenReads, 0, "invalid inputs must fail before credentials are read");
  });
}

contract("conversation reservation search uses a filters array", ["conversations", "list", "--reservation", reservationId, "--filters", '[{"field":"status","operator":"$eq","value":"OPEN"}]', "--fields", "guest,reservation", "--sort=-modifiedAt", "--cursor-after", "next", "--limit", "10"], "/v1/communication/conversations", {
  filters: JSON.stringify([{ field: "status", operator: "$eq", value: "OPEN" }, { field: "reservation._id", operator: "$eq", value: reservationId }]),
  fields: "guest reservation modifiedAt", sort: "-modifiedAt", cursorAfter: "next", limit: 10,
});
contract("conversation cursor projection keeps an existing sort field only once", ["conversations", "list", "--fields", "guest,modifiedAt", "--sort=-modifiedAt"], "/v1/communication/conversations", { fields: "guest modifiedAt", sort: "-modifiedAt", limit: 25 });
contract("conversation get forwards field selection", ["conversations", "get", "conversation", "--fields", "guest,status"], "/v1/communication/conversations/conversation", { fields: "guest status" });
contract("conversation posts can follow pagination cursors", ["conversations", "posts", "conversation", "--cursor-before", "previous", "--sort", "createdAt"], "/v1/communication/conversations/conversation/posts", { cursorBefore: "previous", sort: "createdAt" });
contract("conversation post includes required module and optional sender", ["conversations", "post", "conversation", "--module", "note", "--body", "Internal note", "--sent-by", "host"], "/v1/communication/conversations/conversation/posts", {}, { body: "Internal note", module: { type: "note" }, sentBy: "host" });
contract("conversation send preserves body and recipient arrays", ["conversations", "send", "conversation", "--module", "email", "--body", "First paragraph.\n\nSecond paragraph.", "--to", "one@example.invalid", "--to", "two@example.invalid", "--cc", "cc@example.invalid", "--bcc", "bcc@example.invalid"], "/v1/communication/conversations/conversation/send-message", {}, {
  body: "First paragraph.\n\nSecond paragraph.", module: { type: "email", to: ["one@example.invalid", "two@example.invalid"], cc: ["cc@example.invalid"], bcc: ["bcc@example.invalid"] },
});
for (const command of ["list", "posts"]) invalid(`conversation ${command} rejects conflicting cursors`, ["conversations", command, ...(command === "posts" ? ["conversation"] : []), "--cursor-after", "next", "--cursor-before", "previous"], /only one/);
for (const command of ["post", "send"]) invalid(`conversation ${command} requires explicit module`, ["conversations", command, "conversation", "--body", "text"], /required option.*--module/);
invalid("conversation filters must be an array", ["conversations", "list", "--filters", "{}"], /JSON array/);
invalid("conversation limits reject partial numbers", ["conversations", "list", "--limit", "2oops"], /integer/);

contract("review reply uses reviewReply body key", ["reviews", "reply", "review", "--body", "Thank you"], "/v1/reviews/review/reply", {}, { reviewReply: "Thank you" }, "PUT");
contract("review list includes channel, reservation, and incremental filters", ["reviews", "list", "--listing", "listing", "--reservation", reservationId, "--channel", "custom", "--custom-channel", "Our Site", "--include-custom-channels", "--from", "2026-01-01T00:00:00Z", "--to", "2026-02-01T00:00:00Z", "--limit", "10", "--skip", "5"], "/v1/reviews", {
  listingId: "listing", reservationId, channelId: "custom", customChannelName: "Our Site", includeCustomChannels: true, startDate: "2026-01-01T00:00:00Z", endDate: "2026-02-01T00:00:00Z", limit: 10, skip: 5,
});
contract("review averages keep a single listing ID encoded as an array", ["reviews", "listings-average", "--listing", "one"], "/v1/reviews/listings-average", { "listingIds[]": ["one"] });
contract("review averages serialize multiple listing IDs with array brackets", ["reviews", "listings-average", "--listing", "one", "--listing", "two", "--include-custom-channels"], "/v1/reviews/listings-average", { "listingIds[]": ["one", "two"], includeCustomChannels: true });
invalid("review averages require listings", ["reviews", "listings-average"], /--listing.*required|required option.*--listing/);
invalid("review ranges reject nonexistent dates", ["reviews", "list", "--from", "2026-02-30"], /valid date/);

contract("guest reports use supported default columns", ["guests", "list"], "/v1/guests-crud", { columns: "id fullName guestEmail guestPhone", limit: 25, skip: 0 });
contract("guest reports accept filters and normalized columns", ["guests", "list", "--filters", '{"allergies":{"@in":["feather"]}}', "--columns", "id,fullName", "--limit", "12", "--skip", "2"], "/v1/guests-crud", { columns: "id fullName", filters: '{"allergies":{"@in":["feather"]}}', limit: 12, skip: 2 });
contract("guest get always includes required fields", ["guests", "get", "guest"], "/v1/guests-crud/guest", { fields: "id firstName lastName fullName address" });
contract("guest get supports custom fields", ["guests", "get", "guest", "--fields", "id,tags"], "/v1/guests-crud/guest", { fields: "id tags" });
invalid("unsupported guest q search fails rather than returning unfiltered data", ["guests", "list", "--q", "person"], /does not support --q/);
invalid("guest filters must be an object", ["guests", "list", "--filters", "[]"], /JSON object/);

contract("task status and report filters use the task report schema", ["tasks", "list", "--status", "completed", "--filters", '{"scheduledFor":{"@today":true}}'], "/v1/tasks-open-api/tasks", {
  columns: "id status taskTitle listing assignee scheduledFor", limit: 25, skip: 0,
  filters: '{"scheduledFor":{"@today":true},"status":{"@in":["completed"]}}',
});
invalid("task pagination rejects negative offsets", ["tasks", "list", "--skip=-1"], /integer/);
invalid("task pagination enforces the live API minimum", ["tasks", "list", "--limit", "24"], /integer/);
invalid("task listing shorthand cannot silently return unfiltered data", ["tasks", "list", "--listing", "listing"], /Use --filters/);

for (const [args, path, language] of [
  [["list-fields", "listing"], "/v1/marketing/fields/listing", "all"],
  [["list-channel-fields", "listing", "airbnb2", "--language", "en"], "/v1/marketing/fields/listing/channels/airbnb2", "en"],
  [["list-description-set-fields", "listing", "description", "--language", "es"], "/v1/marketing/fields/listing/description-sets/description", "es"],
]) contract(`marketing ${args[0]} supplies required language`, ["marketing", ...args], path, { language });
contract("rate plan calendar sends required fromDate and toDate", ["rate-plans", "get-calendar", "listing", "rate", "--from", "2026-01-01", "--to", "2026-01-05"], "/v1/rm-rate-plans-ext/ari-calendar/listing/listing/ratePlan/rate", { fromDate: "2026-01-01", toDate: "2026-01-05" });
invalid("rate plan calendar requires date range", ["rate-plans", "get-calendar", "listing", "rate"], /required option.*--from/);
invalid("rate plan calendar rejects reversed ranges", ["rate-plans", "get-calendar", "listing", "rate", "--from", "2026-02-01", "--to", "2026-01-01"], /on or before/);
contract("Airbnb resolutions include required created date range", ["airbnb", "resolutions", reservationId, "--from", "2026-01-01T00:00:00Z", "--to", "2026-02-01T00:00:00Z"], `/v1/airbnb-resolutions-center/reservations/${reservationId}/resolutions`, { from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" });
invalid("Airbnb resolutions require date range", ["airbnb", "resolutions", reservationId], /required option.*--from/);
contract("iCalendar deletion forwards an explicit event strategy", ["icalendar", "delete-imported", "calendar", "--strategy", "preserve_channel_events"], "/v1/icalendar-api/imported-calendars/calendar", { strategy: "preserve_channel_events" }, undefined, "DELETE");
invalid("iCalendar deletion requires a strategy", ["icalendar", "delete-imported", "calendar"], /required option.*--strategy/);
invalid("iCalendar deletion rejects unknown strategies", ["icalendar", "delete-imported", "calendar", "--strategy", "guess"], /Allowed choices/);
contract("payment provider by-listing includes required listing ID", ["payment-providers", "by-listing", "--listing", "listing"], "/v1/payment-providers/provider-by-listing", { listingId: "listing" });
invalid("payment provider by-listing requires listing ID", ["payment-providers", "by-listing"], /required option.*--listing/);
contract("property group pagination uses offset rather than skip", ["properties", "list-groups", "--limit", "200", "--skip", "200", "--type", "COMBO"], "/v1/properties-api/groups/group", { limit: 200, offset: 200, type: "COMBO" });
invalid("property groups reject invalid page sizes", ["properties", "list-groups", "--limit", "201"], /integer/);
contract("adjustable line items accept a zero stay index", ["price-adjustments", "adjustable-line-items", reservationId, "--stay-index", "0"], `/v1/price-adjustments/adjustable-line-items/${reservationId}`, { stayIndex: 0 });
contract("adjustable line items omit optional stay index", ["price-adjustments", "adjustable-line-items", reservationId], `/v1/price-adjustments/adjustable-line-items/${reservationId}`);
invalid("adjustable line items reject fractional stay indices", ["price-adjustments", "adjustable-line-items", reservationId, "--stay-index", "0.5"], /integer/);

for (const [group, command, path] of [
  ["accounting", "journal-entries", "/v1/accounting-api/journal-entries"],
  ["accounting", "journal-entries-all", "/v1/accounting-api/journal-entries/all"],
  ["financials", "journal-entries", "/v1/accounting-api/journal-entries"],
]) {
  contract(`${group} ${command} retains the default 30-day filter`, [group, command], path, { transactionDate: '{"operator":"@in_past_days","value":30}', limit: 100, skip: 0 });
  contract(`${group} ${command} sends documented date and listing filters`, [group, command, "--from", "2026-01-01", "--to", "2026-02-01", "--listing", "one", "--listing", "two", "--owner", "owner", "--vendor", "vendor", "--guest", "guest", "--ledger", "O", "--trigger", "BULK_UPLOADS", "--charge-code", "AF", "--confirmation-code", "CONFIRM", "--name", "Test", "--description", "Example", "--sort-by-date", "DESC", "--limit", "20", "--skip", "10"], path, {
    transactionDate: '{"operator":"@between","value":["2026-01-01","2026-02-01"]}', listings: ["one", "two"], owners: ["owner"], vendors: ["vendor"], guests: ["guest"], ledger: ["O"], triggers: ["BULK_UPLOADS"], chargeCode: ["AF"], reservationConfirmationCodes: ["CONFIRM"], name: "Test", description: "Example", sortByDate: "DESC", limit: 20, skip: 10,
  });
}
invalid("journal reads preserve the date filter required by the live API", ["accounting", "journal-entries", "--no-date-filter"], /unknown option/);
contract("all journal entries support recognition filtering", ["accounting", "journal-entries-all", "--date-filter", '{"operator":"@today","value":true}', "--recognized", "false"], "/v1/accounting-api/journal-entries/all", { transactionDate: '{"operator":"@today","value":true}', recognized: "false", limit: 100, skip: 0 });
invalid("journal entries reject an incomplete date range", ["financials", "journal-entries", "--from", "2026-01-01"], /both --from and --to/);
invalid("journal entries reject date filter objects without value", ["accounting", "journal-entries", "--date-filter", '{"operator":"@today"}'], /operator and value/);
invalid("journal entries reject fractional day counts", ["accounting", "journal-entries", "--days", "2.5"], /integer/);
contract("accounting categories support name filter and paging", ["accounting", "categories", "--q", "Office", "--limit", "10", "--skip", "20"], "/v1/accounting-api/categories", { q: "Office", limit: 10, skip: 20 });
contract("business models include optional listing assignments", ["accounting", "business-models", "--include-assigned-listings", "--limit", "5", "--skip", "10"], "/v1/business-models-api/light-business-models", { includeAssignedListings: true, limit: 5, skip: 10 });
contract("business models preserve unpaginated default", ["accounting", "business-models"], "/v1/business-models-api/light-business-models");
contract("expense reads support documented filters and sorting", ["accounting", "expenses", "--status", "scheduled,paid", "--category", "category", "--vendor", "vendor", "--owner", "owner", "--listing", "listing", "--reservation", reservationId, "--expense-rule", "rule", "--from", "2026-01-01", "--to", "2026-02-01", "--sort-by", "expenseDate", "--sort-order", "ASC", "--limit", "15", "--skip", "30"], "/v1/expenses-api/expenses", {
  status: "scheduled,paid", categoryId: "category", vendorId: "vendor", ownerId: "owner", listingId: "listing", reservationId, expenseRuleId: "rule", expenseDateFrom: "2026-01-01", expenseDateTo: "2026-02-01", sortBy: "expenseDate", sortOrder: "ASC", limit: 15, skip: 30,
});
contract("expense rules list active and draft rules by default", ["accounting", "expense-rules"], "/v1/expenses-api/expense-rules", { limit: 50, skip: 0 });
contract("expense rules support documented filters and sorting", ["accounting", "expense-rules", "--status", "inactive", "--status", "archived", "--listing", "listing", "--category", "category", "--vendor", "vendor", "--name", "cleaning", "--sort-by", "name", "--sort-order", "ASC", "--limit", "100", "--skip", "100"], "/v1/expenses-api/expense-rules", {
  status: ["inactive", "archived"], listingId: "listing", categoryId: "category", vendorId: "vendor", name: "cleaning", sortBy: "name", sortOrder: "ASC", limit: 100, skip: 100,
});
invalid("expense rules reject an undocumented status", ["accounting", "expense-rules", "--status", "paused"], /active, inactive, draft or archived/);
invalid("expense rules enforce the documented page size", ["accounting", "expense-rules", "--limit", "101"], /integer/);
contract("expense rule reads one rule", ["accounting", "expense-rule", "rule-1"], "/v1/expenses-api/expense-rules/rule-1");
contract("expense rule create posts the documented body", ["accounting", "create-expense-rule", "--data", JSON.stringify({ name: "Cleaning", status: "draft" })], "/v1/expenses-api/expense-rules", {}, { name: "Cleaning", status: "draft" });
invalid("expense rule create requires a name", ["accounting", "create-expense-rule", "--data", JSON.stringify({ status: "draft" })], /needs name/);
invalid("expense rule create requires a documented status", ["accounting", "create-expense-rule", "--data", JSON.stringify({ name: "Cleaning", status: "inactive" })], /status draft or active/);
contract("vendor list can request subsequent pages", ["accounting", "vendors", "--limit", "100", "--skip", "100"], "/v1/vendors", { limit: 100, skip: 100 });
invalid("vendors enforce the documented minimum page size", ["accounting", "vendors", "--limit", "1"], /integer/);

for (const command of ["payment-transactions", "payouts-reconciliation"]) {
  const path = "/v1/payment-transactions/reports" + (command === "payouts-reconciliation" ? "/payouts-reconciliation" : "");
  contract(`${command} sends take instead of ignored limit`, ["accounting", command, "--limit", "60", "--skip", "120", "--from", "2026-01-01", "--to", "2026-01-31", "--sub-account", "1234.1"], path, { take: 60, skip: 120, startDate: "2026-01-01", endDate: "2026-01-31", subAccountId: "1234.1" });
  contract(`${command} supports reservation confirmation lookup`, ["accounting", command, "--confirmation-code", "GY-TEST"], path, { take: 25, skip: 0, reservationConfirmationCode: "GY-TEST" });
  invalid(`${command} rejects conflicting confirmation and date filters`, ["accounting", command, "--confirmation-code", "GY-TEST", "--from", "2026-01-01"], /cannot be combined/);
  invalid(`${command} requires a date range or confirmation code`, ["accounting", command], /both --from and --to/);
  invalid(`${command} rejects a start date without an end date`, ["accounting", command, "--from", "2026-01-01"], /both --from and --to/);
  invalid(`${command} rejects an end date without a start date`, ["accounting", command, "--to", "2026-01-31"], /both --from and --to/);
}
contract("payout reconciliation supports a payout ID within a date range", ["accounting", "payouts-reconciliation", "--payout", "1999001136945796604", "--from", "2026-01-01", "--to", "2026-01-31"], "/v1/payment-transactions/reports/payouts-reconciliation", { take: 25, skip: 0, payoutId: "1999001136945796604", startDate: "2026-01-01", endDate: "2026-01-31" });
contract("disbursement list includes report filters and array query parameters", ["accounting", "disbursements", "--from", "2026-01-01", "--to", "2026-01-31", "--created-from", "2026-01-01T00:00:00Z", "--created-to", "2026-01-31T23:59:59Z", "--status", "PROCESSING", "--status", "RECEIVED", "--method", "ACH", "--entity", "Vendor", "--reference", "123", "--sort=-createdAt", "--limit", "10", "--skip", "20"], "/v1/accounting-api/disbursements", {
  payoutDateFrom: "2026-01-01", payoutDateTo: "2026-01-31", createdAtFrom: "2026-01-01T00:00:00Z", createdAtTo: "2026-01-31T23:59:59Z", payoutStatus: ["PROCESSING", "RECEIVED"], payoutMethod: ["ACH"], entityName: "Vendor", referenceNumber: "123", sort: "-createdAt", limit: 10, skip: 20,
});
contract("disbursement lookup uses its dedicated endpoint", ["accounting", "disbursement", "disbursement"], "/v1/accounting-api/disbursements/disbursement");
invalid("disbursement reads reject reversed creation ranges", ["accounting", "disbursements", "--created-from", "2026-03-01T00:00:00Z", "--created-to", "2026-02-01T00:00:00Z"], /on or before/);

contract("listing financial settings no longer imply date filtering", ["financials", "listing", "listing"], "/v1/financials/listing/listing");
invalid("listing financial settings reject unsupported date filters", ["financials", "listing", "listing", "--from", "2026-01-01"], /unknown option/);
contract("owner statements use the real reporting endpoint with month filtering", ["owners", "statements", "--owner", "owner", "--listing", "one", "--listing", "two", "--business-model", "model", "--period-mode", "month", "--year", "2026", "--month", "1", "--updated-since", "2026-01-01T00:00:00Z", "--generated-from", "2026-01-01T00:00:00Z", "--generated-to", "2026-01-31T23:59:59Z", "--statement-type", "MONTHLY", "--status", "APPROVED", "--status", "PENDING", "--shared-via", "EMAIL", "--shared-via", "OWNERS_PORTAL", "--limit", "10", "--skip", "20"], "/v1/owner-statement-api/owner-statements", {
  ownerId: "owner", listingId: ["one", "two"], businessModelId: ["model"], periodMode: "month", year: 2026, month: 1, updatedSince: "2026-01-01T00:00:00Z", generatedAtFrom: "2026-01-01T00:00:00Z", generatedAtTo: "2026-01-31T23:59:59Z", statementType: "MONTHLY", status: ["APPROVED", "PENDING"], sharedVia: ["EMAIL", "OWNERS_PORTAL"], limit: 10, skip: 20,
});
contract("legacy financial owner-statement command retrieves real statements for its listing", ["financials", "owner-statement", "listing", "--period-mode", "year", "--year", "2026"], "/v1/owner-statement-api/owner-statements", { listingId: ["listing"], periodMode: "year", year: 2026, limit: 25, skip: 0 });
for (const [mode, args, params] of [
  ["monthRange", ["--from-year", "2025", "--from-month", "12", "--to-year", "2026", "--to-month", "1"], { fromYear: 2025, fromMonth: 12, toYear: 2026, toMonth: 1 }],
  ["yearRange", ["--from-year", "2025", "--to-year", "2026"], { fromYear: 2025, toYear: 2026 }],
  ["fiscalYear", ["--fiscal-year", "2026"], { fiscalYear: 2026 }],
  ["fiscalYearRange", ["--from-fiscal-year", "2025", "--to-fiscal-year", "2026"], { fromFiscalYear: 2025, toFiscalYear: 2026 }],
]) contract(`owner statement ${mode} serializes its required period fields`, ["owners", "statements", "--period-mode", mode, ...args], "/v1/owner-statement-api/owner-statements", { periodMode: mode, ...params, limit: 25, skip: 0 });
invalid("owner statement period fields require an explicit mode", ["owners", "statements", "--year", "2026"], /--period-mode is required/);
invalid("owner statement month mode requires month", ["owners", "statements", "--period-mode", "month", "--year", "2026"], /--month is required/);
invalid("owner statement month must exist", ["owners", "statements", "--period-mode", "month", "--year", "2026", "--month", "13"], /integer/);
invalid("owner statement ranges cannot run backwards", ["owners", "statements", "--period-mode", "monthRange", "--from-year", "2026", "--from-month", "2", "--to-year", "2026", "--to-month", "1"], /on or before/);
invalid("owner statement updated-since requires a timestamp", ["owners", "statements", "--updated-since", "2026-01-01"], /ISO 8601/);

for (const [command, fields] of [["folio-overview", "hostPayout,perStayTotals.stayIndex"], ["folio-invoice-items", "title,totalPrice,adjustments.amount"]]) {
  const path = command === "folio-overview" ? "/v1/guest-folio/overview" : "/v1/guest-folio/invoice-items";
  contract(`${command} uses comma-separated rather than repeated array parameters`, ["financials", command, "--reservations", `${reservationId}, ${secondId}`, "--fields", fields], path, { reservationIds: `${reservationId},${secondId}`, fields });
  invalid(`${command} requires field selection`, ["financials", command, "--reservations", reservationId], /required option.*--fields/);
  invalid(`${command} rejects more than 200 reservations`, ["financials", command, "--reservations", Array(201).fill(reservationId).join(","), "--fields", "title"], /1-200/);
  invalid(`${command} rejects invalid reservation IDs`, ["financials", command, "--reservations", "short", "--fields", "title"], /24 characters/);
  invalid(`${command} rejects empty field lists`, ["financials", command, "--reservations", reservationId, "--fields", ""], /at least one field/);
}

contract("rate plan list includes required channel and pagination fields", ["integrations", "rate-plans", "--channel", "bookingCom", "--sort", "name", "--limit", "10", "--skip", "20"], "/v1/rm-rate-plans-ext/rate-plans", { channelId: "bookingCom", sort: "name", limit: 10, skip: 20 });
contract("rate plans by-listing includes required channel and defaults", ["rate-plans", "by-listing", "listing", "--channel", "booking_engine"], "/v1/rm-rate-plans-ext/rate-plans/listing/listing", { channelId: "booking_engine", sort: "name", limit: 25, skip: 0 });
invalid("rate plan list requires a channel", ["integrations", "rate-plans"], /required option.*--channel/);
invalid("rate plans by-listing requires a channel", ["rate-plans", "by-listing", "listing"], /required option.*--channel/);
contract("marketing translation includes required language", ["marketing", "upsert-translation", "listing", "--language", "en", "--data", '{"fields":[{"field":"title","value":"Example"}]}'], "/v1/marketing/fields/listing/upsert", { language: "en" }, { fields: [{ field: "title", value: "Example" }] }, "PUT");
invalid("marketing translation requires language before parsing input", ["marketing", "upsert-translation", "listing", "--data", "{}"], /required option.*--language/);
contract("promotion property list supplies includeChildren default", ["promotions", "list-properties", "promotion"], "/v1/rm-promotions/promotions/promotion/listings", { includeChildren: false });
contract("promotion property list can include children", ["promotions", "list-properties", "promotion", "--include-children"], "/v1/rm-promotions/promotions/promotion/listings", { includeChildren: true });
contract("house rules use comma-separated required property IDs", ["properties", "list-house-rules", "--property-ids", "one, two"], "/v1/properties/house-rules/", { propertyIds: "one,two" });
invalid("house rules cannot request an unspecified portfolio", ["properties", "list-house-rules"], /required option.*--property-ids/);
invalid("house rules reject empty property IDs", ["properties", "list-house-rules", "--property-ids", "one,"], /nonempty/);
contract("webhook secret lookup includes the callback URL", ["webhooks", "secret", "--url", "https://example.invalid/hooks?target=guesty"], "/v1/webhooks-v2/secret", { url: "https://example.invalid/hooks?target=guesty" });
invalid("webhook secret lookup requires a callback URL", ["webhooks", "secret"], /required option.*--url/);

test("photo uploads send a multipart file and optional caption without a manual boundary", async (t) => {
  const temporary = mkdtempSync(join(tmpdir(), "guesty-photo-contract-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const file = join(temporary, "sample.jpeg");
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  writeFileSync(file, bytes);
  const result = await run(t, ["properties", "upload-photo", "listing", "--data-file", file, "--caption", "Example caption"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.trace.requests.length, 1);
  assert.deepEqual(result.trace.requests[0], {
    url: "https://open-api.guesty.com/v1/properties-api/property-photos/property-photos/listing/upload/blob",
    method: "POST", body: "binary", contentType: "multipart/form-data",
    multipart: [{ name: "file", filename: "sample.jpeg", type: "image/jpeg", data: bytes.toString("base64") }, { name: "caption", value: "Example caption" }],
  });
});
invalid("photo upload requires a file", ["properties", "upload-photo", "listing"], /required option.*--data-file/);

contract("listing search normalizes fields and preserves supported filters", ["listings", "list", "--fields", "id,title,address", "--q", "Cozy", "--city", "Test City", "--tags", "Example", "--ids", "one,two", "--view", "view", "--sort=-title", "--inactive", "--limit", "10", "--skip", "20"], "/v1/listings", {
  fields: "id title address", q: "Cozy", city: "Test City", tags: "Example", ids: "one,two", viewId: "view", sort: "-title", active: false, limit: 10, skip: 20,
});
contract("listing get uses space-delimited field selection", ["listings", "get", "listing", "--fields", "id,title,address"], "/v1/listings/listing", { fields: "id title address" });
for (const command of ["payment-provider", "get-payment-provider"]) contract(`listing ${command} uses a separate query object`, ["listings", command, "listing"], "/v1/listings/listing", { fields: "paymentProviderId" });
contract("listing base price patches the manual PriceOptimizer price", ["listings", "set-base-price", "listing", "--base-price", "199.5"], "/v1/dynamic-pricing/listings/listing/base-price", {}, { basePrice: 199.5 }, "PATCH");
invalid("listing base price must be at least 1", ["listings", "set-base-price", "listing", "--base-price", "0.5"], /--base-price must be a number at least 1/);
invalid("listing base price must be a number", ["listings", "set-base-price", "listing", "--base-price", "cheap"], /--base-price must be a number/);
invalid("listing base price is required", ["listings", "set-base-price", "listing"], /--base-price/);
invalid("listing search rejects contradictory status filters", ["listings", "list", "--active", "--inactive"], /only one/);
invalid("listing search rejects invalid pagination", ["listings", "list", "--limit", "10bad"], /integer/);

test("owner document creation sends its required PDF and metadata as multipart", async (t) => {
  const temporary = mkdtempSync(join(tmpdir(), "guesty-document-contract-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const file = join(temporary, "sample.pdf");
  const bytes = Buffer.from("%PDF-1.7\nfixture");
  writeFileSync(file, bytes);
  const result = await run(t, ["owners", "create-document", "owner", "--data-file", file, "--name", "Example contract", "--type", "CONTRACT", "--description", "Example description", "--shared", "--start-date", "2026-01-01", "--end-date", "2026-12-31"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.trace.requests, [{
    url: "https://open-api.guesty.com/v1/owners/owner/documents", method: "POST", body: "binary", contentType: "multipart/form-data",
    multipart: [
      { name: "file", filename: "sample.pdf", type: "application/pdf", data: bytes.toString("base64") },
      { name: "name", value: "Example contract" }, { name: "type", value: "CONTRACT" }, { name: "isShared", value: "true" },
      { name: "description", value: "Example description" }, { name: "startDate", value: "2026-01-01" }, { name: "endDate", value: "2026-12-31" },
    ],
  }]);
});
invalid("owner document creation requires a file", ["owners", "create-document", "owner", "--name", "Document"], /required option.*--data-file/);
invalid("owner document creation requires a document name", ["owners", "create-document", "owner", "--data-file", "file.pdf"], /required option.*--name/);
test("oversized owner document fails before authentication or network", async (t) => {
  const temporary = mkdtempSync(join(tmpdir(), "guesty-document-size-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const file = join(temporary, "oversized.pdf");
  writeFileSync(file, Buffer.alloc(5 * 1024 * 1024 + 1));
  const result = await run(t, ["owners", "create-document", "owner", "--data-file", file, "--name", "Document"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /5 MB/);
  assert.deepEqual(result.trace.requests, []);
  assert.equal(result.trace.tokenReads, 0);
});

contract("guest payment methods retain the unscoped default request", ["guests", "payment-methods", "guest"], "/v1/guests/guest/payment-methods");
contract("guest payment methods can specify the reservation for VCC context", ["guests", "payment-methods", "guest", "--reservation", reservationId], "/v1/guests/guest/payment-methods", { reservationId });
test("guest payment methods help explains the reservation context", async (t) => {
  const result = await run(t, ["guests", "payment-methods", "--help"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--reservation <id>/);
  assert.match(result.stdout, /virtual credit cards/);
  assert.deepEqual(result.trace.requests, []);
});

// ─── SIM-179: every documented Open API operation has a named command ────────

const guestId = "507f1f77bcf86cd799439013";
const paymentId = "507f1f77bcf86cd799439014";

contract("payments list reads one reservation's payments", ["payments", "list", "--reservation", reservationId], "/v1/payments", { reservationId });
invalid("payments list requires a reservation", ["payments", "list"], /required option.*--reservation/);
contract("payments get reads a payment", ["payments", "get", paymentId], `/v1/payments/${paymentId}`);
const newPayment = { reservationId, paymentMethodId: "method", amount: 125.5, shouldBePaidAt: "2026-12-01T00:00:00.000Z", note: "Balance" };
contract("payments create posts the documented body", ["payments", "create", "--data", JSON.stringify(newPayment)], "/v1/payments", {}, newPayment);
const deposit = { reservationId, paymentMethodId: "method", amount: 500, isSecurityDeposit: true, releaseAuthorizationHold: { shouldTriggerAt: "2026-12-10T00:00:00.000Z" } };
contract("payments create supports a security deposit hold", ["payments", "create", "--data", JSON.stringify(deposit)], "/v1/payments", {}, deposit);
invalid("payments create enforces the minimum amount", ["payments", "create", "--data", JSON.stringify({ ...newPayment, amount: 0.5 })], /at least 1/);
invalid("payments create requires a payment method", ["payments", "create", "--data", JSON.stringify({ reservationId, amount: 10 })], /paymentMethodId/);
invalid("payments create rejects a hold that is also a deposit", ["payments", "create", "--data", JSON.stringify({ ...deposit, isAuthorizationHold: true })], /cannot both be true/);
invalid("payments create requires a deposit release time", ["payments", "create", "--data", JSON.stringify({ ...deposit, releaseAuthorizationHold: undefined })], /releaseAuthorizationHold\.shouldTriggerAt/);
invalid("payments create requires a dated schedule", ["payments", "create", "--data", JSON.stringify({ ...newPayment, shouldBePaidAt: "tomorrow" })], /shouldBePaidAt must be a valid date/);
invalid("payments create requires a time zone in the schedule", ["payments", "create", "--data", JSON.stringify({ ...newPayment, shouldBePaidAt: "2026-12-01T00:00:00" })], /ISO 8601 date-time including a timezone/);
contract("payments update patches a processor payment", ["payments", "update", paymentId, "--data", '{"amount":200}'], `/v1/payments/${paymentId}`, {}, { amount: 200 }, "PATCH");
invalid("payments update requires a documented field", ["payments", "update", paymentId, "--data", '{"status":"CANCELLED"}'], /paymentMethodId, amount, shouldBePaidAt, or note/);
contract("payments charge posts to /pay", ["payments", "charge", paymentId], `/v1/payments/${paymentId}/pay`, {}, undefined, "POST");
contract("payments cancel posts without a body", ["payments", "cancel", paymentId], `/v1/payments/${paymentId}/cancel`, {}, undefined, "POST");
contract("payments capture without an amount captures the full hold", ["payments", "capture", paymentId], `/v1/payments/${paymentId}/capture`, {}, {});
contract("payments capture sends a partial amount and note", ["payments", "capture", paymentId, "--amount", "75", "--note", "Damage"], `/v1/payments/${paymentId}/capture`, {}, { amount: 75, note: "Damage" });
contract("payments refund sends a partial amount", ["payments", "refund", paymentId, "--amount", "40.25"], `/v1/payments/${paymentId}/refund`, {}, { amount: 40.25 });
invalid("payments refund rejects a note over 500 characters", ["payments", "refund", paymentId, "--note", "x".repeat(501)], /at most 500/);
contract("payments chargeback records the documented fields", ["payments", "chargeback", paymentId, "--amount", "90", "--at", "2026-10-01T12:00:00Z", "--reason", "Fraud", "--note", "Bank notice", "--case-id", "dp_123"],
  `/v1/payments/${paymentId}/chargeback`, {}, { amount: 90, note: "Bank notice", chargebackAt: "2026-10-01T12:00:00Z", reason: "Fraud", caseId: "dp_123" });
invalid("payments chargeback requires an amount", ["payments", "chargeback", paymentId], /required option.*--amount/);
invalid("payments chargeback limits the case ID", ["payments", "chargeback", paymentId, "--amount", "1", "--case-id", "x".repeat(101)], /at most 100/);
const recorded = { reservationId, amount: 300, paymentMethod: { method: "BANK_TRANSFER" }, confirmationCode: "GY-123456" };
contract("payments record posts an offline payment", ["payments", "record", "--data", JSON.stringify(recorded)], "/v1/payments/record", {}, recorded);
invalid("payments record rejects the legacy CASH method", ["payments", "record", "--data", JSON.stringify({ ...recorded, paymentMethod: { method: "CASH" } })], /paymentMethod\.method must be one of RECORDED_CASH/);
invalid("payments record requires a payment method", ["payments", "record", "--data", JSON.stringify({ reservationId, amount: 300 })], /paymentMethod\.method/);
contract("payments update-recorded patches a recorded payment", ["payments", "update-recorded", paymentId, "--data", '{"note":"Corrected"}'], `/v1/payments/${paymentId}/record`, {}, { note: "Corrected" }, "PATCH");
invalid("payments update-recorded requires a documented field", ["payments", "update-recorded", paymentId, "--data", "{}"], /shouldBePaidAt, amount/);
contract("payments record-refund builds the refund body", ["payments", "record-refund", paymentId, "--amount", "20", "--method", "BCOM", "--at", "2026-10-02T09:30:00-07:00", "--note", "Booking.com refund"],
  `/v1/payments/${paymentId}/record/refund`, {}, { amount: 20, note: "Booking.com refund", paymentMethod: { method: "BCOM" }, refundedAt: "2026-10-02T09:30:00-07:00" });
contract("payments update-recorded-refund patches one refund", ["payments", "update-recorded-refund", paymentId, "refund", "--method", "CHECK"], `/v1/payments/${paymentId}/record/refund/refund`, {}, { paymentMethod: { method: "CHECK" } }, "PATCH");
invalid("payments update-recorded-refund requires a change", ["payments", "update-recorded-refund", paymentId, "refund"], /Use --amount, --method, --at, or --note/);
contract("payments methods lists a guest's methods", ["payments", "methods", "--guest", guestId], "/v1/payment-methods", { guestId });
contract("payments methods lists a reservation's methods", ["payments", "methods", "--reservation", reservationId], "/v1/payment-methods", { reservationId });
invalid("payments methods needs exactly one owner", ["payments", "methods", "--guest", guestId, "--reservation", reservationId], /exactly one of --guest or --reservation/);
contract("payments method reads one method", ["payments", "method", "method"], "/v1/payment-methods/method");
const vaulted = { guestId, paymentProviderId: "provider", confirmationCode: "GY-123456", stripeCardToken: "pm_test", reuse: true };
contract("payments create-method vaults a tokenized card", ["payments", "create-method", "--data", JSON.stringify(vaulted)], "/v1/payment-methods", {}, vaulted);
invalid("payments create-method needs exactly one token", ["payments", "create-method", "--data", JSON.stringify({ ...vaulted, _id: "guesty-pay" })], /exactly one of _id/);

contract("basic fees list repeats listing IDs", ["basic-fees", "list", "--listing", "one", "--listing", "two"], "/v1/basic-fees/listings", { listingIds: ["one", "two"] });
invalid("basic fees list caps a request at 50 listings", ["basic-fees", "list", ...Array.from({ length: 51 }, (_, index) => ["--listing", `l${index}`]).flat()], /at most 50/);
contract("basic fees get reads one listing", ["basic-fees", "get", "listing"], "/v1/basic-fees/listings/listing");
contract("basic fees channel reads a channel's fee", ["basic-fees", "channel", "listing", "airbnb2"], "/v1/basic-fees/listings/listing/channels/airbnb2");
contract("basic fees delete removes a listing's fees", ["basic-fees", "delete", "listing"], "/v1/basic-fees/listings/listing", {}, undefined, "DELETE");
const basicFeeBody = { cleaningFee: { value: { multiplier: "PER_STAY", formula: 150, valueType: "FIXED" } }, channelConfigurations: [{ channel: "airbnb2", cleaningFee: { value: { multiplier: "PER_STAY", formula: 10, valueType: "PERCENTAGE" } } }] };
contract("basic fees set replaces fees and can update sub-units", ["basic-fees", "set", "listing", "--update-sub-units", "--data", JSON.stringify(basicFeeBody)], "/v1/basic-fees/listings/listing", { shouldUpdateSubUnits: true }, basicFeeBody, "PUT");
invalid("basic fees set requires channelConfigurations", ["basic-fees", "set", "listing", "--data", JSON.stringify({ cleaningFee: basicFeeBody.cleaningFee })], /channelConfigurations as an array/);
invalid("basic fees set allows only PER_STAY percentages", ["basic-fees", "set", "listing", "--data", JSON.stringify({ channelConfigurations: [], cleaningFee: { value: { multiplier: "PER_NIGHT", formula: 5, valueType: "PERCENTAGE" } } })], /PER_STAY for a PERCENTAGE/);
contract("additional fee listings reads an account fee's listings", ["additional-fees", "listings", "fee"], "/v1/additional-fees/fee/listings");
contract("additional fee assign-listings posts the listing IDs", ["additional-fees", "assign-listings", "fee", "--listing", reservationId, "--listing", "000000000000000000000001"], "/v1/additional-fees/fee/listings/assign", {}, { listingIds: [reservationId, "000000000000000000000001"] });
contract("additional fee unassign-listings posts the listing IDs", ["fees", "unassign-listings", "fee", "--listing", secondId], "/v1/additional-fees/fee/listings/unassign", {}, { listingIds: [secondId] });
invalid("additional fee assign-listings requires a listing", ["additional-fees", "assign-listings", "fee"], /at least one --listing/);
invalid("additional fee assign-listings requires 24-hex listing IDs", ["additional-fees", "assign-listings", "fee", "--listing", "listing"], /24-character hex listing ID/);
invalid("additional fee unassign-listings rejects repeated listing IDs", ["additional-fees", "unassign-listings", "fee", "--listing", secondId, "--listing", secondId], /must be unique/);

const commission = { channel: "bookingCom", source: "bookingCom", commission: { value: 15, of: ["ACCOMMODATION_FARE", "CLEANING_FEE"] }, tax: 7, isPreDeduct: true };
contract("channel commission v2 reads account entries", ["channel-commission", "account-v2"], "/v1/channel-commissions-v2/account");
contract("channel commission v2 replaces account entries", ["channel-commission", "account-update-v2", "--data", JSON.stringify([commission])], "/v1/channel-commissions-v2/account", {}, [commission], "PUT");
invalid("channel commission v2 requires a source", ["channel-commission", "account-update-v2", "--data", JSON.stringify([{ channel: "manual" }])], /\[0\]\.source is required/);
invalid("channel commission v2 requires a list for bulk updates", ["channel-commission", "account-update-v2", "--data", JSON.stringify(commission)], /JSON array/);
contract("channel commission v2 creates one entry", ["channel-commission", "create-v2", "--data", JSON.stringify({ ...commission, unitTypeId: "listing" })], "/v1/channel-commissions-v2", {}, { ...commission, unitTypeId: "listing" });
invalid("channel commission v2 rejects percentages over 100", ["channel-commission", "create-v2", "--data", JSON.stringify({ ...commission, commission: { value: 120, of: ["PAYOUT"] } })], /percentage from 0 to 100/);
contract("channel commission v2 updates one entry", ["channel-commission", "update-v2", "entry", "--data", JSON.stringify(commission)], "/v1/channel-commissions-v2/entry", {}, commission, "PATCH");
contract("channel commission v2 deletes one entry", ["channel-commission", "delete-v2", "entry"], "/v1/channel-commissions-v2/entry", {}, undefined, "DELETE");
contract("channel commission v2 reads listing entries", ["channel-commission", "listing-v2", "listing"], "/v1/channel-commissions-v2/unit-type/listing");
contract("channel commission v2 replaces listing entries", ["channel-commission", "listing-update-v2", "listing", "--data", JSON.stringify([commission])], "/v1/channel-commissions-v2/unit-type/listing", {}, [commission], "PUT");
contract("channel commission v2 reads effective listing entries", ["channel-commission", "listing-effective-v2", "listing"], "/v1/channel-commissions-v2/unit-type/listing/actual");
contract("channel commission v2 reads the listing level", ["channel-commission", "listing-level-v2", "listing"], "/v1/channel-commissions-v2/unit-type/listing/level-configurations");
contract("channel commission v2 sets the listing level", ["channel-commission", "listing-level-update-v2", "listing", "--level", "UNIT_TYPE"], "/v1/channel-commissions-v2/unit-type/listing/level-configurations", {}, { levelEntityType: "UNIT_TYPE" }, "PUT");
invalid("channel commission v2 level is required", ["channel-commission", "listing-level-update-v2", "listing"], /required option.*--level/);
contract("channel commission v2 sets a reservation amount on one date", ["channel-commission", "reservation-update-v2", reservationId, "--amount", "12.5", "--date", "2026-11-01"], `/v1/channel-commissions-v2/reservations/${reservationId}`, {}, { realizationDates: { date: "2026-11-01" }, amount: 12.5 }, "PUT");
contract("channel commission v2 sets a reservation amount over a range", ["channel-commission", "reservation-update-v2", reservationId, "--amount", "0", "--from", "2026-11-01", "--to", "2026-11-30"], `/v1/channel-commissions-v2/reservations/${reservationId}`, {}, { realizationDates: { from: "2026-11-01", to: "2026-11-30" }, amount: 0 }, "PUT");
invalid("channel commission v2 takes one recognition shape", ["channel-commission", "reservation-update-v2", reservationId, "--amount", "1", "--date", "2026-11-01", "--from", "2026-11-01", "--to", "2026-11-02"], /--date, or --from with --to/);
invalid("channel commission v2 requires both range ends", ["channel-commission", "reservation-update-v2", reservationId, "--amount", "1", "--from", "2026-11-01"], /both --from and --to/);

contract("folio settings snapshot uses comma-separated parameters", ["financials", "folio-settings-snapshot", "--reservations", `${reservationId}, ${secondId}`, "--fields", "taxes.name,currencyConversion"], "/v1/guest-folio/settings-snapshot", { reservationIds: `${reservationId},${secondId}`, fields: "taxes.name,currencyConversion" });
invalid("folio settings snapshot rejects invalid reservation IDs", ["financials", "folio-settings-snapshot", "--reservations", "short", "--fields", "markup"], /24 characters/);
invalid("folio settings snapshot requires fields", ["financials", "folio-settings-snapshot", "--reservations", reservationId], /required option.*--fields/);

const payoutMethod = { type: "ACH", accountHolderName: "Owner LLC", bankName: "Example Bank", accountNumber: "000123", routingNumber: "110000000", accountType: "CHECKING" };
contract("owner payout method read", ["owners", "payout-method", "owner"], "/v1/payouts/owners/owner");
contract("owner payout method create", ["owners", "create-payout-method", "owner", "--data", JSON.stringify(payoutMethod)], "/v1/payouts/owners/owner", {}, payoutMethod);
contract("owner payout method update", ["owners", "update-payout-method", "owner", "--data", JSON.stringify(payoutMethod)], "/v1/payouts/owners/owner", {}, payoutMethod, "PUT");
invalid("owner payout method requires a bank name", ["owners", "create-payout-method", "owner", "--data", JSON.stringify({ ...payoutMethod, bankName: undefined })], /body\.bankName is required/);
const bulkPayouts = { items: [{ entityId: "owner", payoutMethod }] };
contract("owner payout methods bulk create", ["owners", "bulk-create-payout-methods", "--data", JSON.stringify(bulkPayouts)], "/v1/payouts/owners/bulk", {}, bulkPayouts);
invalid("owner payout methods bulk create requires owner IDs", ["owners", "bulk-create-payout-methods", "--data", JSON.stringify({ items: [{ payoutMethod }] })], /items\[0\]\.entityId is required/);

contract("business model category update", ["accounting", "update-business-model", "model", "--category", "Luxury"], "/v1/business-models-api/light-business-models/model", {}, { category: "Luxury" }, "PATCH");
contract("business model category can be cleared", ["accounting", "update-business-model", "model", "--clear-category"], "/v1/business-models-api/light-business-models/model", {}, { category: null }, "PATCH");
invalid("business model update needs one category option", ["accounting", "update-business-model", "model"], /--category or --clear-category/);
contract("business models v2 list filters and pages", ["accounting", "business-models-v2", "--scope", "latest", "--status", "active", "--category", "short-term-rental", "--search", "PMC", "--cursor", "next", "--limit", "20"], "/v1/business-models-api/v2/business-models", { scope: "latest", status: "active", category: "short-term-rental", search: "PMC", cursor: "next", limit: 20 });
contract("business model v2 get", ["accounting", "business-model-v2", "model"], "/v1/business-models-api/v2/business-models/model");
contract("business model v2 create sends the body", ["accounting", "create-business-model-v2", "--data", '{"name":"PMC split","pillars":[],"status":"active"}'], "/v1/business-models-api/v2/business-models", {}, { name: "PMC split", pillars: [], status: "active" });
contract("business model v2 update posts a new version", ["accounting", "update-business-model-v2", "model", "--data", '{"name":"PMC split","pillars":[]}'], "/v1/business-models-api/v2/business-models/model", {}, { name: "PMC split", pillars: [] });
contract("business model versions sort and page", ["accounting", "business-model-versions", "model", "--sort", "version", "--limit", "5"], "/v1/business-models-api/v2/business-models/model/versions", { limit: 5, sort: "version" });
contract("business model reservation history pages", ["accounting", "business-model-reservation-history", "model", "--cursor", "next"], "/v1/business-models-api/v2/business-models/model/reservation-history", { cursor: "next" });
contract("business model pillars by repeated id", ["accounting", "business-model-pillars", "--id", "one", "--id", "two"], "/v1/business-models-api/v2/pillars", { ids: ["one", "two"] });
contract("business model pillar get", ["accounting", "business-model-pillar", "pillar"], "/v1/business-models-api/v2/pillars/pillar");
contract("business model pillar update", ["accounting", "update-business-model-pillar", "pillar", "--data", '{"pillarType":"fees","defaultRule":{},"rules":[]}'], "/v1/business-models-api/v2/pillars/pillar", {}, { pillarType: "fees", defaultRule: {}, rules: [] });
contract("reservation business model can include the model", ["accounting", "reservation-business-model", reservationId, "--include-business-model"], `/v1/business-models-api/v2/reservations/${reservationId}`, { include: "businessModel" });
invalid("business model v2 create needs name", ["accounting", "create-business-model-v2", "--data", '{"pillars":[]}'], /needs name/);
invalid("business model v2 update needs pillars", ["accounting", "update-business-model-v2", "model", "--data", '{"name":"PMC split"}'], /needs pillars/);
invalid("business model v2 create checks scopeMode", ["accounting", "create-business-model-v2", "--data", '{"name":"PMC split","pillars":[],"scopeMode":"WEEKLY"}'], /scopeMode must be one of/);
invalid("business models v2 limit is 1-100", ["accounting", "business-models-v2", "--limit", "101"], /--limit/);
invalid("business models v2 status is checked", ["accounting", "business-models-v2", "--status", "deleted"], /status/);
invalid("business model pillars need an id", ["accounting", "business-model-pillars"], /--id 1 to 50 times/);
invalid("business model pillar update checks pillarType", ["accounting", "update-business-model-pillar", "pillar", "--data", '{"pillarType":"bonus","defaultRule":{},"rules":[]}'], /pillarType/);
const vendor = { company: "Fix-It Co", firstName: "Grace", lastName: "Hopper", email: ["vendor@example.invalid"], phone: ["+15035550100"] };
contract("vendor create posts the documented body", ["accounting", "create-vendor", "--data", JSON.stringify(vendor)], "/v1/vendors", {}, vendor);
invalid("vendor create requires an email", ["accounting", "create-vendor", "--data", JSON.stringify({ ...vendor, email: [] })], /at least one address/);
invalid("vendor create requires a company", ["accounting", "create-vendor", "--data", JSON.stringify({ ...vendor, company: "" })], /needs company/);
contract("vendor update patches a vendor", ["accounting", "update-vendor", "vendor", "--data", '{"notes":"Preferred"}'], "/v1/vendors/vendor", {}, { notes: "Preferred" }, "PATCH");
invalid("vendor update requires a field", ["accounting", "update-vendor", "vendor", "--data", "{}"], /at least one vendor field/);

contract("reservation guests lists the reservation's guest refs", ["reservations", "guests", reservationId], `/v1/reservations-v3/${reservationId}/guests`);
contract("reservation assign-guest sends the guest ID and type", ["reservations", "assign-guest", reservationId, "--guest-id", "guest", "--type", "infant"], `/v1/reservations-v3/${reservationId}/guests/assign`, {}, { _id: "guest", type: "infant" }, "PUT");
contract("reservation unassign-guest sends only the guest ID", ["reservations", "unassign-guest", reservationId, "--guest-id", "guest"], `/v1/reservations-v3/${reservationId}/guests/unassign`, {}, { _id: "guest" }, "PUT");
invalid("reservation assign-guest requires a guest type", ["reservations", "assign-guest", reservationId, "--guest-id", "guest"], /required option.*--type/);
invalid("reservation assign-guest rejects undocumented guest types", ["reservations", "assign-guest", reservationId, "--guest-id", "guest", "--type", "child"], /Allowed choices are adult, children, infant, pet/);
invalid("reservation unassign-guest requires a guest ID", ["reservations", "unassign-guest", reservationId], /required option.*--guest-id/);
invalid("reservation unassign-guest rejects a blank guest ID", ["reservations", "unassign-guest", reservationId, "--guest-id", " "], /non-empty guest ID/);
contract("reservation lock-property posts the property lock", ["reservations", "lock-property", reservationId], `/v1/reservations-v3/${reservationId}/property-lock`, {}, undefined, "POST");
contract("reservation unlock-property deletes the property lock", ["reservations", "unlock-property", reservationId], `/v1/reservations-v3/${reservationId}/property-lock`, {}, undefined, "DELETE");
contract("reservation report-csv requires a timezone and forwards paging", ["reservations", "report-csv", "view", "--timezone", "America/Los_Angeles", "--limit", "10", "--skip", "5"], "/v1/reservations-reports/view/csv", { timezone: "America/Los_Angeles", limit: 10, skip: 5 });
invalid("reservation report-csv rejects unknown timezones", ["reservations", "report-csv", "view", "--timezone", "Mars/Olympus"], /valid IANA timezone/);
invalid("reservation report-csv requires a timezone", ["reservations", "report-csv", "view"], /required option.*--timezone/);
contract("reservation report-search maps filters to the documented bracket parameters", ["reservations", "report-search", "--from", "2026-01-01", "--to", "2026-01-31", "--check-out-from", "2026-01-02", "--check-out-to", "2026-02-01", "--created-from", "2025-12-01T00:00:00Z", "--created-before", "2026-01-01T00:00:00Z", "--status", "confirmed,reserved", "--exclude-status", "canceled,inquiry", "--listing", "one,two", "--confirmation-code", "GY-1", "--source", "direct", "--limit", "50", "--skip", "10", "--sort", "-checkIn"], "/v1/reservations-reports/reservations/search", {
  "filter[checkInDate][gte]": "2026-01-01", "filter[checkInDate][lte]": "2026-01-31", "filter[checkOutDate][gte]": "2026-01-02", "filter[checkOutDate][lte]": "2026-02-01",
  "filter[createdAt][gte]": "2025-12-01T00:00:00Z", "filter[createdAt][lt]": "2026-01-01T00:00:00Z", "filter[status]": "confirmed,reserved", "filter[status][nin]": "canceled,inquiry",
  "filter[listingId]": "one,two", "filter[confirmationCode]": "GY-1", "filter[source]": "direct", limit: 50, skip: 10, sort: "-checkIn",
});
contract("reservation report-search defaults to the documented page and sort", ["reservations", "report-search"], "/v1/reservations-reports/reservations/search", { limit: 25, skip: 0, sort: "-_id" });
invalid("reservation report-search rejects a page over 100", ["reservations", "report-search", "--limit", "101"], /between 1 and 100/);
invalid("reservation report-search takes dates, not datetimes, for check-in", ["reservations", "report-search", "--from", "2026-01-01T00:00:00Z"], /YYYY-MM-DD/);
invalid("reservation report-search rejects reversed ranges", ["reservations", "report-search", "--from", "2026-02-01", "--to", "2026-01-01"], /on or before/);
invalid("reservation report-search rejects undocumented sorts", ["reservations", "report-search", "--sort", "status"], /Allowed choices/);

for (const [args, path, method, replacement] of [
  [["reservations", "add-payment", reservationId, "--data", "{}"], `/v1/reservations/${reservationId}/payments`, "POST", /"guesty payments create", or "guesty payments record"/],
  [["reservations", "refund-payment", reservationId, paymentId, "--data", "{}"], `/v1/reservations/${reservationId}/payments/${paymentId}/refund`, "POST", /"guesty payments refund"/],
  [["channel-commission", "account"], "/v1/channel-commission/account", "GET", /"guesty channel-commission account-v2"/],
  [["guests", "payment-methods", guestId], `/v1/guests/${guestId}/payment-methods`, "GET", /"guesty payments methods --guest <id>"/],
  [["listings", "custom-fields", "listing"], "/v1/listings/listing/custom-fields", "GET", /"guesty properties custom-fields <propertyId>"/],
  [["reservations", "export-email", "--data", "{}"], "/v1/reservations.email", "POST", /Guesty documents no replacement/],
]) {
  test(`deprecated ${args.slice(0, 2).join(" ")} still works and names its replacement on stderr`, async (t) => {
    const result = await run(t, args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /\[deprecated\]/);
    assert.match(result.stderr, replacement);
    assert.equal(result.trace.requests.length, 1);
    assert.equal(new URL(result.trace.requests[0].url).pathname, path);
    assert.equal(result.trace.requests[0].method, method);
    assert.deepEqual(JSON.parse(result.stdout), { ok: true }, "stdout stays machine-readable");
  });
}
