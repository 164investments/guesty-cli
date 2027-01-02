//! Port of src/commands/additional-fees.ts.

use crate::bail;
use crate::cli::Command;
use crate::client::{Fetch, Params, get, guesty_fetch};
use crate::commands::query_options::{collect, empty_list};
use crate::error::Result;
use crate::json::Json;
use crate::output::print;
use crate::stdin;

/// The `listingIds` body of the [Beta] assign and unassign operations: one or
/// more unique 24-hex listing IDs (`000000000000000000000001` means every listing).
fn listing_ids_body(listings: &[String]) -> Result<Json> {
    if listings.is_empty() {
        bail!("Give at least one --listing.");
    }
    let mut ids: Vec<Json> = Vec::with_capacity(listings.len());
    for (index, id) in listings.iter().enumerate() {
        if id.len() != 24 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            bail!("--listing must be a 24-character hex listing ID (000000000000000000000001 for all listings).");
        }
        if listings[..index].contains(id) {
            bail!("--listing IDs must be unique.");
        }
        ids.push(Json::String(id.clone()));
    }
    let mut body = crate::json::Map::new();
    body.insert("listingIds".to_string(), Json::Array(ids));
    Ok(Json::Object(body))
}

/// `assign-listings` / `unassign-listings`: POST the listing IDs to `action`.
fn listing_assignment(spec: &str, description: &str, action: &'static str) -> Command {
    Command::new(spec)
        .description(description)
        .required_option_parsed(
            "--listing <id>",
            "Listing ID; repeat for more (000000000000000000000001 for all listings)",
            collect,
            empty_list(),
        )
        .action(move |c| {
            let body = listing_ids_body(c.opts.list("listing"))?;
            let path = format!("/v1/additional-fees/{}/listings/{action}", c.arg(0));
            print(&guesty_fetch(&path, Fetch::json("POST", body))?);
            Ok(())
        })
}

/// A `--data`-or-stdin command that sends its JSON body to `path(id)`.
fn body_command(spec: &str, description: &str, method: &'static str, path: fn(&crate::cli::Call) -> String) -> Command {
    Command::new(spec).description(description).option("--data <json>", "JSON body").action(move |c| {
        let body = stdin::data_or_stdin(c.opts.str("data"))?;
        print(&guesty_fetch(&path(c), Fetch::json(method, body))?);
        Ok(())
    })
}

pub fn command() -> Command {
    Command::new("additional-fees")
        .alias("fees")
        .description("Manage additional fees")
        // --- Account-level fees ---
        .command(Command::new("list-account").description("List account-level fees").action(|_| {
            print(&get("/v1/additional-fees/account", Params::new())?);
            Ok(())
        }))
        .command(body_command("create-account", "Create an account-level fee (--data or stdin)", "POST", |_| {
            "/v1/additional-fees/account".to_string()
        }))
        // --- Listing-level fees ---
        .command(Command::new("list-listing <listingId>").description("List fees for a listing").action(|c| {
            print(&get(&format!("/v1/additional-fees/listing/{}", c.arg(0)), Params::new())?);
            Ok(())
        }))
        .command(body_command(
            "create-listing <listingId>",
            "Create a listing-level fee (--data or stdin)",
            "POST",
            |c| format!("/v1/additional-fees/listing/{}", c.arg(0)),
        ))
        // --- Fee operations ---
        .command(body_command("update <id>", "Update a fee (--data or stdin)", "PATCH", |c| {
            format!("/v1/additional-fees/{}", c.arg(0))
        }))
        .command(Command::new("delete <id>").description("Delete a fee").action(|c| {
            print(&guesty_fetch(&format!("/v1/additional-fees/{}", c.arg(0)), Fetch::method("DELETE"))?);
            Ok(())
        }))
        // --- [Beta] Account-level fee listing assignments ---
        .command(
            Command::new("listings <additionalFeeId>")
                .description("[Beta] List the listings an account-level fee is assigned to")
                .action(|c| {
                    print(&get(&format!("/v1/additional-fees/{}/listings", c.arg(0)), Params::new())?);
                    Ok(())
                }),
        )
        .command(listing_assignment(
            "assign-listings <additionalFeeId>",
            "[Beta] Assign listings to an account-level fee",
            "assign",
        ))
        .command(listing_assignment(
            "unassign-listings <additionalFeeId>",
            "[Beta] Unassign listings from an account-level fee",
            "unassign",
        ))
        // --- Quote & inquiry ---
        .command(body_command(
            "calculate <quoteId>",
            "Calculate fee amount for a quote (--data or stdin)",
            "POST",
            |c| format!("/v1/additional-fees/quotes/{}/amount", c.arg(0)),
        ))
        .command(body_command(
            "add-upsell <inquiryId>",
            "Add upsell fee to an inquiry (--data or stdin)",
            "POST",
            |c| format!("/v1/additional-fees/inquiries/{}/upsells", c.arg(0)),
        ))
}
