# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Existing Rust + Tauri 2 desktop application, React/TypeScript and Vite; web UI runs inside the desktop WebView, browser preview is available.

## Users

The user's workflow is configuring private train telemetry protocols and testing signal values against receiving systems. Job: construct exact packet bytes, select signals and values per test case, send to one or more project addresses and inspect actual results.

## Product Purpose

SendP groups communication addresses, dynamic packet layouts, imported Excel point tables and saved send cases by project. The console shows case states, actual transmitted signal values, charts, events and send history.

## Operating Context

Choose/create a project → configure addresses and dynamic packet → inspect configuration → configure cases → start/stop sending and inspect results. PMA8T/Java parser compatibility, exact byte offsets, Base64 transport, constant/random/Rhai-generated values and per-case train numbers are established requirements.

## Capabilities and Constraints

Preserve current functionality and project data. Keep top-level configuration/console navigation, context-specific side menus, light/dark/system themes, consistent 36px single-line inputs and centered packet tables. No fragmentation animations. Communication debug and byte comparison have been removed. Encoding utilities provide Base64 and base 2–16 integer conversion. Minimum desktop window is 900×680. Native networking is available only in Tauri.

## Brand Commitments

Product name SendP. Chinese UI. User explicitly requests replacing the current green/teal visual identity with a UI appropriate for a packet-sending tool; no fixed new palette or reference product has been specified.

## Evidence on Hand

Source in src and src-tauri; requirements/development/verification docs. Existing screenshots and controlled-browser regression fixtures show real UI and illustrative test project data; these are not production device measurements.

## Product Principles

- Exact byte and value interpretation must stay legible.
- Separate configuration from sending, with independent case runtime.
- Make running, failed, selected and disabled states distinguishable.
- Keep destructive actions scoped to the current project and explicit.
