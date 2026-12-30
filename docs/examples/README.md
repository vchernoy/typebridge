# Active Markdown examples

In TypeBridge, choose **Documents → From template or example…** and pick one of these: it opens as
your own new Markdown document, ready to edit. Open Preview to use it, and share it as a rendered page
to let recipients use the same controls. The app bundles these files, so an edit here changes what it
offers; keep instructions for getting a document into the editor in this page, not in the examples.
They use the ActiveMD packages pinned in [package.json](../../package.json).

- [Delivery choices](delivery-choices.md): radio buttons, a dropdown and number
  field synchronized to one delivery input, with named constants and formatted option labels.
- [Trip budget](trip-budget.md): radio travel choices and a lodging dropdown,
  with readable numeric fields, a slider, dependent per-person costs and a lodging/travel pie.
- [Phone plans](phone-plans.md): a form-like comparison; monthly data use and
  both plans' prices drive the two bills, a conditional verdict and the
  break-even point. Its local calculation helpers use value-producing blocks.
- [Quick quiz](quick-quiz.md): numeric, single- and multiple-choice questions
  with Check, Retry and a score; one answer follows a live calculator value.

Author new number fields as `:edit[Accessible name]{input=name}` and sliders as
`:slider[Accessible name]{input=name step=1}`. Bracket names are accessible-only;
write visible wording in the surrounding prose. Radio/select brackets label the
visible group and options. Declare defaults in calc, not on controls; a choice
input's default must match an option. Keep `:value[total]` for output values.

Accepted values save separately from source when storage policy permits. Reset
inputs restores calc defaults. Share current values only by explicitly enabling
that option in Share. No control change edits the authored Markdown.

A block such as `basic = { extra = max(gb - included, 0); basicFee + extra * extraPrice }`
returns its final expression; `extra` stays local to that calculation. Use blocks for
private intermediate steps, and keep names at document scope when other outputs need them.

The welcome phone-plan example (`src/host/welcome-example.md`) is a TypeBridge adaptation
of the ActiveMD phone-plan/compare-plans examples, rather than a byte-for-byte mirror: it
follows compare-plans’ expanded calculations and ends with TypeBridge editing/sharing
instructions. The chooser example here uses local Calc helpers and omits those
instructions. Keep their slider wording consistent: when prose already supplies a `:value` and its unit, use
`output=none` on the slider so the number is shown once. Welcome and template tests
check the rendered outputs as well as preserving the labelled, interactive control (#765).
