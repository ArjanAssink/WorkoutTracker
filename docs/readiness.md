# How readiness is worked out

The same model runs in two places: the **website** (WorkoutTracker: the dashboard's
"Today" card and the Recovery page) and the **app** (Coach.local: the Today screen's
Recovery card and the Recovery screen behind it). This document says what each computes,
why, and which research it rests on. The two copies of this file are kept the same
(WorkoutTracker `docs/readiness.md`, CoachLocal `docs/readiness.md`). Change the numbers
here and in both code bases together.

Last revised 2026-12-22, when HRV and resting heart rate moved from fixed scales against a
28-day median to z-scores against a 60-day normal, and the app began taking HRV from the
readings made while asleep.

## The shape: two reads, never one number

Readiness is two separate reads and a suggestion that reads both:

1. **Recovery**: a 0–100 rating of last night's body signals against your own normal,
   then compared with your previous 60 rated nights: *above / about / below your usual*.
2. **Training load**: the acute:chronic ratio of daily effort.
3. **Suggestion**: one rule per combination of the two, e.g. *below + building → ease off*,
   *about + in line → train as planned*, *anything + spiking → hold back*.

Load is never added into the recovery number. HRV and resting heart rate already react to
hard training, so folding load in would count it twice. WHOOP keeps Recovery and Strain
apart for the same reason, and Altini warns against composite scores that mix
behaviour into physiology [5].

## Recovery: the 0–100 rating

Each component scores 0–100. The rating is their weighted mean. A component without data
drops out and the weights of the rest are scaled up. A night needs sleep plus HRV or
resting heart rate to be rated at all. Better than usual never scores above 100: being
rested is the ceiling, not a bonus.

| Component | Against | Scale | Weight | Web | App |
| --- | --- | --- | --- | --- | --- |
| Sleep | typical night, median of 90 days | 100 at typical, 0 at half of it | 30 | ✓ | ✓ |
| HRV | your 60-day normal, ln(ms) | 100 within ±0.5 sd, −40 per sd beyond, 0 at −3 sd | 25 | ✓ | ✓ |
| Resting HR | your 60-day normal, bpm | the same | 25 | ✓ | ✓ |
| Wake-ups | typical count | −12 per extra wake-up | 10 | ✓ | — |
| Respiratory rate | 90-day typical | −25 per breath/min above | 5 | ✓ | — |
| Wrist temperature | 28-day median | −40 per +0.5 °C | 5 | ✓ | — |

The app reads only sleep, HRV and resting heart rate from Health. Its rating renormalises
over those three, so the same night can score a few points differently in the two places.

### HRV and resting heart rate, in detail

For each night:

- **Normal** = the mean and standard deviation of the 60 days before the night (the night
  itself excluded), once 14 values exist. HRV is taken as `ln(ms)` first.
- **z** = (tonight − mean) ÷ max(sd, floor), signed so that positive is better (for resting
  heart rate, lower is better). Floors: 0.08 in ln(HRV), roughly ±8 %, and 1.5 bpm, so a
  very steady history does not turn a small wobble into many standard deviations.
- **Points** = 100 − max(0, −z − 0.5) × 40, clamped to 0–100.
- The line beside the bar, e.g. "−6% vs normal", is tonight against the centre of that
  normal: the geometric mean for HRV, the mean for resting heart rate.

Why this and not a fixed percentage:

- **Your own spread, not a fixed scale.** HRV-guided training judges each value against the
  athlete's own variation, not a population cut-off [1][2][3]. The old scale (0 at −40 %
  HRV, 0 at +10 bpm) treated a −10 % night the same for someone whose HRV routinely
  swings ±25 % as for someone who varies ±5 %.
- **Log scale for HRV.** HRV is right-skewed and its error grows with its size, so the
  literature analyses ln(HRV) [1][2][6]. A −20 % and a +25 % night are then equally far
  from normal, as they are physiologically.
- **A dead zone at half a standard deviation.** Plews and Buchheit call ±0.5 sd the
  *smallest worthwhile change* [1][2]. HRV-guided cycling training held the plan while the
  rolling HRV stayed inside it and eased off when it fell below [3]. A change inside it is
  everyday noise, so it costs nothing.
- **60 days.** HRV4Training builds its normal range from the last 60 days [5]. That is long
  enough to estimate a spread, and short enough to follow fitness and the seasons. The
  "above / about / below your usual" comparison also uses 60 nights.

### HRV from the night (app)

Apple Watch stores HRV as SDNN from short background readings, several a day and more
overnight. The research measures HRV at standardised rest, usually on waking or during
sleep [2]. WHOOP and Oura use the night. Daytime readings move with posture, activity,
caffeine and stress. Apple Watch HRV agrees reasonably with ECG at rest, much less well
otherwise [7][8].

So **the app now takes each night's HRV as the mean of the readings made between falling
asleep and waking**. Only on a day with no night in Health does it fall back to the day's
average.

The **website** still stores the day's average. Changing it means keeping the reading times
through the import and re-importing the history, otherwise old and new values would sit in
one baseline. That is open (see below).

### Sleep

Sleep is scored against your typical night: the median over the last 90 days, one fixed
reference per report rather than a moving one. 100 at typical, falling linearly to 0 at
half of it. Sleep loss impairs performance and recovery, but the dose-response is not well
established and the evidence on single nights is mixed [9]. So the scale stays simple and
only takes off points for sleeping less than usual, never adds them for sleeping more.

### Above, about or below your usual

Last night's rating is compared with the ratings of the previous 60 rated nights: z within
±0.5 sd is *about your usual*. The spread is floored at 6 points, so "usual" is never
narrower than ±3. There is no band under 14 rated nights. A rating more than 2 days old is
shown but not used for today's suggestion. The 7-night line on both Today cards is this
rating, with the dashed line at your usual.

On the website, a respiratory-rate or wrist-temperature component under 50 overrides
everything with "something may be brewing — keep it easy". The app does not read those
signals.

## Training load

- **Effort** is a heart-rate score per workout (Banister TRIMP against your resting heart
  rate and observed max). Without heart rate it falls back to MET-minutes.
- **Acute** and **chronic** are the 7-day and 42-day exponentially weighted moving averages
  of daily effort, seeded over 180 days. The EWMA follows Williams et al. [11], who proposed it
  over rolling averages because it weights recent days more, as the effect of training fades.
- **Ratio** bands follow Gabbett [10]: under 0.8 lighter than you are used to, 0.8–1.3 in
  line, 1.3–1.5 building, over 1.5 a spike. Under 10 training days in the last 42 there is
  no ratio.

What we do **not** claim: the ratio's link to injury has been challenged on statistical
grounds. Acute load is part of chronic load (mathematical coupling) [12], the ratio adds
noise and artefacts [13], and later work argues the theory should be dropped [14]. Coyne et
al. found the coupling made little practical difference in their data [15]. So the ratio
is shown only as a description: how this week compares with the last six. Neither the
website nor the app calls it an injury risk. It still enters the suggestion, because a
sharp rise in load is worth noticing whatever it predicts.

## What was considered and left out

- **A 7-day rolling HRV average as the daily score** (Plews [1], used by Javaloyes [3]).
  It tracks training status over weeks and needs three or more readings a week [4]. Here,
  the 60-night comparison of the rating does that job, and the daily score stays
  responsive to a single bad night. A rolling-HRV trend line is a candidate for the
  Recovery page.
- **The coefficient of variation of HRV** ("variation in variability"). It fell toward
  non-functional overreaching in Plews' case study [1], but that was two athletes and one
  overreached. Not yet replicated, so not scored.
- **Sleep debt over several nights.** Plausible, but the dose-response evidence is mixed
  [9], so not scored.
- **Vendors' scores.** WHOOP and Oura describe their inputs (HRV, resting heart rate, sleep,
  temperature against personal baselines) but not their weights [16][17]. Nothing was
  copied from them.
- **Weights (30/25/25/10/5/5).** These are judgement, not research. No study gives weights
  for a composite like this. Re-check them against your own history: does a low rating
  precede bad sessions?

## Open

- Website: store HRV from the readings taken asleep, as the app does. This needs reading
  times kept through `dailyRecovery` and a full re-import (`npm run sync`).
- Check the thresholds (0.5 sd, 40 points per sd, the floors, the ratio bands) against
  the person's own history and session ratings.

## Where it lives

| | Website (WorkoutTracker) | App (Coach.local) |
| --- | --- | --- |
| Rating | `src/domain/recovery.ts` (`withBaselines`, `rateDay`, `scoreFromZ`) | `Packages/CoachKit/Sources/CoachKit/RecoveryRating.swift` |
| Usual, load, suggestion | `src/domain/readiness.ts` | `Packages/CoachKit/Sources/CoachKit/Readiness.swift` |
| Night HRV | — (day's average) | `Sleep.overnight` in `Sleep.swift`, read in `HealthLibrary.readSignals` |
| Tests | `test/recovery.test.ts`, `test/readiness.test.ts` | `RecoveryRatingTests.swift`, `ReadinessTests.swift`, `SleepTests.swift` |
| On screen | dashboard "Today" card; Recovery page | Today › Recovery card; Recovery screen › "How it's worked out" |

## References

1. Plews DJ, Laursen PB, Kilding AE, Buchheit M (2012). Heart rate variability in elite
   triathletes, is variation in variability the key to effective training? A case comparison.
   *Eur J Appl Physiol* 112(11):3729–41. <https://pubmed.ncbi.nlm.nih.gov/22367011/>
2. Buchheit M (2014). Monitoring training status with HR measures: do all roads lead to
   Rome? *Front Physiol* 5:73. <https://pmc.ncbi.nlm.nih.gov/articles/PMC3936188/>
3. Javaloyes A, Sarabia JM, Lamberts RP, Moya-Ramon M (2019). Training prescription guided by
   heart-rate variability in cycling. *Int J Sports Physiol Perform* 14(1):23–32.
   <https://pubmed.ncbi.nlm.nih.gov/29809080/>
4. Plews DJ et al. (2014). Monitoring training with heart-rate variability: how much
   compliance is needed for valid assessment? *Int J Sports Physiol Perform* 9(5):783–90.
   <https://www.researchgate.net/publication/259319333>
5. Altini M. What's your normal range for heart rate variability (HRV)? HRV4Training.
   <https://marcoaltini.substack.com/p/whats-your-normal-range-for-heart>
6. Australian Institute of Sport. Heart rate variability best-practice guide.
   <https://www.ais.gov.au/__data/assets/pdf_file/0013/1130260/HRV-BPG_FINAL.pdf>
7. Hernando D et al. (2018). Validation of the Apple Watch for heart rate variability
   measurements during relax and mental stress in healthy subjects. *Sensors* 18(8):2619.
   <https://www.ncbi.nlm.nih.gov/pmc/articles/PMC6111985/>
8. Validity of heart rate variability measured with Apple Watch Series 6 compared to
   laboratory measures (2025). *Sensors*. <https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12031371/>
9. Fullagar HHK et al. (2015). Sleep and athletic performance: the effects of sleep loss on
   exercise performance, and physiological and cognitive responses to exercise. *Sports Med*
   45(2):161–86. <https://pubmed.ncbi.nlm.nih.gov/25315456/>
10. Gabbett TJ (2016). The training–injury prevention paradox: should athletes be training
    smarter and harder? *Br J Sports Med* 50(5):273–80.
11. Williams S, West S, Cross MJ, Stokes KA (2017). Better way to determine the
    acute:chronic workload ratio? *Br J Sports Med* 51(3):209–10.
12. Lolli L et al. (2019). Mathematical coupling causes spurious correlation within the
    conventional acute-to-chronic workload ratio calculations. *Br J Sports Med*
    53(15):921–2. <https://bjsm.bmj.com/content/53/15/921>
13. Impellizzeri FM et al. (2020). Acute:chronic workload ratio: conceptual issues and
    fundamental pitfalls. *Int J Sports Physiol Perform* 15(6):907–13.
14. Impellizzeri FM et al. (2021). What role do chronic workloads play in the acute to
    chronic workload ratio? Time to dismiss ACWR and its underlying theory. *Sports Med* 51. <https://iris.univr.it/retrieve/e34cfb98-e922-4c2f-aab5-18583ab7e31b/Impellizzeri_What%20Role%20Do%20Chronic%20Workloads%20Play_SportMed_2021.pdf>
15. Coyne JOC et al. (2019). Does mathematical coupling matter to the acute to chronic
    workload ratio? A case study from elite sport. *Int J Sports Physiol Perform*.
    <https://ro.ecu.edu.au/ecuworkspost2013/7321/>
16. WHOOP. What is the Recovery score, and how is it calculated?
    <https://www.community.whoop.com/t/what-is-the-recovery-score-and-how-is-it-calculated/107>
17. Oura. Readiness score. <https://ouraring.com/blog/readiness-score/>
