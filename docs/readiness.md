# How readiness is worked out

The same model runs in two places: the **website** (WorkoutTracker: the dashboard's
"Today" card and the Recovery page) and the **app** (Coach.local: the Today screen's
Recovery card and the Recovery screen behind it). This document says what each computes,
why, and which research it rests on. The two copies of this file are kept the same
(WorkoutTracker `docs/readiness.md`, CoachLocal `docs/readiness.md`). Change the numbers
here and in both code bases together.

Last revised 2026-12-22. That day HRV and resting heart rate moved from fixed scales against a
28-day median to z-scores against a 60-day normal. Both places began taking HRV from the
readings made while asleep, and both began showing how the parts add up to the score. The
thresholds were also checked against the person's own history (see "Checked against your own
history").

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

### How the parts add up

The score is each part's points times its share of the weights present, summed:

    score = Σ points × weight ÷ Σ weights (of the parts that have data)

For example, a night with all six parts: sleep 90 × 30 % + HRV 100 × 25 % + resting HR 50 × 25 %
+ wake-ups 80 × 10 % + respiratory rate 100 × 5 % + wrist temperature 80 × 5 %
= 27.0 + 25.0 + 12.5 + 8.0 + 5.0 + 4.0 = 81.5, shown as 82. A night without wrist temperature
divides by 95 instead of 100, so each remaining weight counts slightly more.

Every screen that shows the score also shows this sum:
- **Website, Today card:** "How the score adds up" (points, weight share, what each adds, the total).
- **Spoken Ask (Workout Sync app):** gets the same from `GET /api/brief/readiness`.
- **Coach.local:** a "Points × weight" line under the bars, and a "How the score adds up" section
  on the Recovery screen.

Each bar shows a part's points out of 100, never the measurement itself. "HRV 86" means 86 of
100 points, not 86 ms or 86 % of normal; the measurement is the text beside it, e.g. "−6% vs
normal"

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

### HRV from the night

Apple Watch stores HRV as SDNN from short background readings, several a day and more
overnight. The research measures HRV at standardised rest, usually on waking or during
sleep [2]. WHOOP and Oura use the night. Daytime readings move with posture, activity,
caffeine and stress. Apple Watch HRV agrees reasonably with ECG at rest, much less well
otherwise [7][8].

So **each night's HRV is the mean of the readings made between falling asleep and waking**:

- **App:** `Sleep.overnight`. It reads the HRV samples straight from Health, so all the history
  it shows is on the new basis. Only a day with no night in Health falls back to the day's
  average.
- **Website:** `dailyRecovery` keeps each reading's time and stores `hrvNight` (and
  `hrvNightSamples`) beside the day average `hrv`. This works for the export import and the
  Workout Sync app's raw records. Health Auto Export sends HRV already aggregated by day,
  without times, so its rows keep only the day average. The rating uses `hrvNight` against a
  normal built from `hrvNight` values once 14 of them exist in the 60 days before. Until then
  it uses the day average against day averages and says so: "vs normal (day average)". A
  normal therefore never mixes the two kinds. Older rows gain `hrvNight` when the history is
  re-imported (`npm run sync`); rows merge, so nothing else changes.

### Per-signal reads (app)

The Recovery screen also shows each signal on its own, as better / usual / worse than your
previous 60 days. The suggestion falls back to these when there is no fresh rating. HRV is
read on the log scale there too, with the same 0.08 floor. "Usual" is the geometric mean and
the usual range is a ± percentage around it.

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

## Checked against your own history

On 2026-12-22 the live data (two years of rated nights, the lifting log's session ratings, the
workouts and the illness notes from the training logs) was used to test whether other settings
would do better. Findings:

- **The morning rating did not predict that day's lifting-session rating.** The rank
  correlation was about zero, and none of the variants tried did better: dead zone 0, 0.5 or
  1 sd, 20, 40 or 60 points per sd. Nothing in this data points to other values, so the
  research defaults stay.
- **Yesterday's effort did not move the rating, HRV or resting HR** in this history. Hard days
  were few, and HRV was still the day average.
- **Nights around noted illnesses did not stand out** in any part. The notes mark when an
  illness was mentioned, not when it began, so they are a weak test.
- **The floors rarely bind.** The typical spread is well above both floors.
- **The scale is generous.** About 70 % of nights sit inside the dead zone for each heart
  signal, as expected for ±0.5 sd one-sided, and a large share of nights score 95 or more. The
  *above / about / below your usual* comparison is what tells nights apart, which is why the
  suggestion reads that rather than the number.

So the thresholds are research defaults that this history neither supports nor contradicts.
Re-check them once a few months of asleep-only HRV exist, since that signal should be cleaner.
The analysis is easy to repeat from `/api/recovery/data`, `/api/lifts/ratings`,
`/api/workouts` and the setbacks in `/api/lifts`.

## Open

- Re-import the history once (`npm run sync`, on the Mac with a fresh Health export), so past
  nights gain `hrvNight`. Until 14 asleep nights exist in the 60 days before a night, the
  website rates HRV on the day average.
- Re-run the history check above after a few months of asleep-only HRV.

## Where it lives

| | Website (WorkoutTracker) | App (Coach.local) |
| --- | --- | --- |
| Rating | `src/domain/recovery.ts` (`withBaselines`, `rateDay`, `scoreFromZ`) | `Packages/CoachKit/Sources/CoachKit/RecoveryRating.swift` |
| Usual, load, suggestion | `src/domain/readiness.ts` | `Packages/CoachKit/Sources/CoachKit/Readiness.swift` |
| Night HRV | `hrvNight` in `dailyRecovery`; preferred in `rateDay` | `Sleep.overnight` in `Sleep.swift`, read in `HealthLibrary.readSignals` |
| How it adds up | `ratingTerms` (`recovery.ts`), `readinessSum` (dashboard), the readiness brief | `Rating.terms`, `RecoveryText.sumLine` |
| Tests | `test/recovery.test.ts`, `test/readiness.test.ts`, `test/briefs.test.ts` | `RecoveryRatingTests.swift`, `ReadinessTests.swift`, `SleepTests.swift` |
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
