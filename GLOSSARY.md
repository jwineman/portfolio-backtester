# Portfolio Backtester

Daily portfolio and asset allocation backtesting engine and interactive web workspace for comparing custom multi-asset strategies against market benchmarks.

## Language

**Calendar-Year Return**:
The percentage return of a series over a single calendar year, measured from the prior year-end closing value to the current year-end closing value. For the opening year of a window, the window's first closing value serves as the baseline so annual returns compound to the total cumulative return.
_Avoid_: Annualized return, CAGR, YoY return

**Partial-Year Period**:
A **Calendar-Year Return** whose window starts after the opening week of the year or ends before the final week of the year (for example, a mid-year launch or a year-to-date period). Displayed with an explicit partial marker (`YYYY*` for a partial opening year, `YYYY YTD` for an incomplete final year) and its exact date span.
_Avoid_: Stub year, truncated year

**Time-Weighted Return (TWR)**:
Percentage investment performance isolated from the timing and size of external cash flows (contributions and withdrawals). Used for **Calendar-Year Return** bars even when dollar-wealth DCA mode is active.
_Avoid_: Money-weighted return, XIRR, dollar return
