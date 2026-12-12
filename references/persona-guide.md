# Persona guide

No personas or scenarios ship with this skill. For every project, you work out who really uses it, propose personas and scenarios, and the user approves them before anything runs.

## Where to look
Read the project before proposing anything: site copy, navigation, product catalogue and categories, sign-up fields, pricing, the roles and permissions in the code, any README or brief. Each persona's `rationale` cites what it came from (a page, a category, a file).

## Dimensions to cover
Consider each; include only what fits this audience.
- **Role / account type**: from the roles in the code (admin, manager, staff, customer, guest, vendor…). Each persona's `role` must be a role in `.qa/config.json` (`personas --role-check <role>`).
- **Audience segment**: the kinds of customers this business serves, from its content. A pet shop might have a dog parent, a cat parent, a first-time owner, a gift buyer; an ERP might have an accountant and a warehouse manager.
- **Age and life stage**: when relevant, for example a young buyer on a phone vs an older customer who needs larger text and clearer steps.
- **Tech comfort and behaviour**: first-time and unsure, in a hurry, careless with input, power user, someone trying to see what they shouldn't.
- **Device and conditions**: phone or desktop, slow network, keyboard only or screen reader.

## Persona file: `.qa/personas/<slug>.md`
```markdown
---
name: First-time cat parent
role: customer
segment: cat owner, first pet
age_group: 25-34
tech_comfort: medium, shops on phone
behaviour: browses before buying, uses coupons
device: mobile
network: normal
should_see: [cat food and kitten products, cat-relevant recommendations]
should_not_see: [dog-only products in recommendations, admin menu]
rationale: The shop has separate Cat and Dog categories (/collections/cat, /collections/dog) and a "new pet" guide.
status: proposed
---

Who they are and what they want, in a few sentences. Fictional: never a real customer.
```

## Scenario file: `.qa/scenarios/<slug>.md`
```markdown
---
name: Cat parent orders kitten food with a coupon
personas: [First-time cat parent]
goal: Buy kitten food and a toy using a coupon
expected:
  - Only cat products are recommended along the way
  - The coupon reduces the total
  - The order appears in the admin panel with the discounted total
status: proposed
---

1. Open the shop on a phone.
2. Browse to kitten food and add one to the cart.
3. Add a toy, apply the coupon, check out in test mode.
```

## Review loop
- Write new files with `status: proposed`, show them as a short list, and approve only what the user approves (`personas --approve persona:<name>` / `scenario:<name>`).
- A scenario runs only when it and every persona it names are approved.
- Never edit approved files without asking; propose additions when the app gains roles, categories or flows.
