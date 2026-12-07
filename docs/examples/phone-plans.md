# Which phone plan is cheaper?

Paste this document into TypeBridge, choose Markdown, and open Preview, then share it
as a rendered page. The recipient moves the slider or edits the prices; both bills
and the verdict update for them.

Move the slider to your monthly data use. Both bills and the verdict update as you go.

```calc
input gb = 8 in 0..40              // GB of data a month
input basicFee = 10 in 0..100      // Basic: monthly fee
input included = 5 in 0..40        // Basic: GB included
input extraPrice = 3 in 0..20      // Basic: price per extra GB
input unlimitedFee = 25 in 0..100  // Unlimited: monthly fee
basic = {
  extra = max(gb - included, 0)
  basicFee + extra * extraPrice
}
unlimited = unlimitedFee
saving = abs(basic - unlimited)
breakEven = {
  feeGap = max(unlimitedFee - basicFee, 0)
  included + feeGap / max(extraPrice, 0.01)
}
```

I use :slider[Data per month in GB]{input=gb step=1 output=none} **:value[gb] GB** a month.

| | Basic | Unlimited |
|---|---|---|
| Monthly fee | \$:edit[Basic monthly fee]{input=basicFee step=1} | \$:edit[Unlimited monthly fee]{input=unlimitedFee step=1} |
| Data included | :edit[Basic GB included]{input=included step=1} GB, then \$:edit[Price per extra GB]{input=extraPrice step=0.5} per GB | everything |
| **Your bill** | **\$:value[basic]{format=fixed:2}** | **\$:value[unlimited]{format=fixed:2}** |

::::::when[basic < unlimited]
:::tip[Basic is cheaper]
You save **\$:value[saving]{format=fixed:2}** a month, or \$:value[saving * 12]{format=fixed:0} a year.
:::
::::::

::::::when[basic > unlimited]
:::tip[Unlimited is cheaper]
You save **\$:value[saving]{format=fixed:2}** a month, or \$:value[saving * 12]{format=fixed:0} a year.
:::
::::::

::::::when[basic == unlimited]
:::note[It's a tie]
Both plans cost \$:value[basic]{format=fixed:2} at this usage.
:::
::::::

:::::details[How the Basic bill is worked out]

$$
\begin{aligned}
\text{Basic} &= \text{monthly-fee} + \max(\text{used-gb} - \text{data-included},\ 0) \cdot \text{rate-per-gb} \\
&= \${{basicFee}} + \max({{gb}}\text{GB} - {{included}}\text{GB},\ 0\text{GB}) \cdot \${{extraPrice}}/\text{GB} \\
&= \${{basicFee}} + {{max(gb - included, 0)}}\text{GB} \cdot \${{extraPrice}}/\text{GB} \\
&= \${{basic | fixed:2}}
\end{aligned}
$$

::::when[unlimitedFee <= basicFee]
Unlimited never costs more than Basic at these prices.
::::
::::when[unlimitedFee > basicFee]
:::when[extraPrice > 0]
Above about :value[breakEven]{format=fixed:1} GB a month, Unlimited costs less.
:::
:::when[extraPrice <= 0]
Extra data is free, so Basic never costs more than Unlimited at these prices.
:::
::::
:::::
