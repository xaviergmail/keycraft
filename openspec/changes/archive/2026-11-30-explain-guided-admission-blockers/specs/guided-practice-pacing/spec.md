# Spec Delta

## ADDED Requirements

### Requirement: Explain current admission evidence
Guided status SHALL reuse gate score, classified outcomes, and per-spelling streaks. When blocked, it SHALL identify the lesson, each unmet threshold/value, and deficient spellings. For recent outcomes, it SHALL separately report recorded toward 20 and unaided successes toward 18, never using a denominator that implies missing outcomes were attempted. The gate SHALL require 80/100, 20 classified outcomes with ≥18 unaided successes, and four consecutive unaided successes for all 17 spellings.

#### Scenario: Full key coverage does not hide other failures
- **GIVEN** a lesson has four consecutive unaided successes in all 17 spelled keys but has a score of 79 and 17 unaided successes in its latest 20 classified outcomes
- **WHEN** the learner views the guided curriculum panel
- **THEN** the panel says the lesson is not ready and identifies both the 80/100 score requirement and the 18-of-20 unaided-outcome requirement with their current values
- **AND** it does not describe the lesson as complete because it is 17/17 keys

#### Scenario: A short outcome window is not ready
- **GIVEN** a lesson has 18 classified outcomes, all 18 are unaided successes
- **WHEN** the learner views the guided curriculum panel
- **THEN** the panel says the lesson is not ready and separately reports `18 recorded (20 required)` and `18 unaided successes (18 required)`
- **AND** it does not report a complete recent-outcome criterion or present the shortfall as an `18/18` outcome window

#### Scenario: An earlier review miss is actionable
- **GIVEN** the newest admitted lesson meets every criterion but a missed review leaves an earlier admitted lesson with only three consecutive unaided successes for G♯
- **WHEN** the learner views the guided curriculum panel before the next existing exercise continuation/offer boundary
- **THEN** the earlier lesson is identified as the current blocker, its four-consecutive-success criterion is shown as 3/4, and G♯ is named as the deficient spelling
- **AND** the panel does not imply that the newest lesson alone controls admission

#### Scenario: Enharmonic spellings remain distinct
- **GIVEN** G♯ has a deficient streak while A♭ has a passing streak for the blocking lesson
- **WHEN** the panel lists deficient spellings
- **THEN** it names G♯ and does not substitute A♭ merely because they share a piano pitch
- **AND** if both histories are deficient, it lists both spellings separately

### Requirement: Report truthful guided admission state
The guided curriculum panel SHALL distinguish eligibility at the existing exercise continuation boundary, insufficient mastery, an active persisted decline cooldown, and a catalog with no unadmitted lesson. The panel SHALL NOT offer or start a lesson itself. Exhaustion takes precedence over mastery and cooldown; after cooldown expires, show the current evidence.

#### Scenario: A declined offer is distinct from missing mastery
- **GIVEN** all admitted lessons pass the current gate and a declined offer has a future cooldown expiry
- **WHEN** the learner views the guided curriculum panel
- **THEN** it reports that the next lesson is eligible at the next normal continuation/offer boundary but its offer is actively suppressed until the cooldown expires
- **AND** it does not report a mastery deficiency or imply a direct-start action

#### Scenario: Cooldown expiry rechecks the same gate
- **GIVEN** a declined offer's cooldown has expired
- **WHEN** the learner views the panel
- **THEN** the panel clears cooldown messaging and reports the next lesson as eligible at the next normal continuation/offer boundary when current evidence still passes
- **AND** if current evidence no longer passes, it reports the blocking lesson and failed criteria instead of treating expiry as admission
- **AND** viewing the panel does not create a new offer or change offer timing

#### Scenario: Exhausted catalog is not a nonexistent blocker
- **GIVEN** every catalog lesson is already admitted, at least one admitted lesson remains unmastered, and a persisted future cooldown is present
- **WHEN** the learner views the guided curriculum panel
- **THEN** it reports an exhausted/all-admitted catalog without naming a nonexistent next lesson or treating the unfinished admitted lesson as an admission blocker
- **AND** it may name unfinished admitted material as practice guidance
- **AND** the schedule remains unchanged: it focuses unfinished entries and otherwise continues review without creating an offer

#### Scenario: An all-admitted mastered catalog remains review-only
- **GIVEN** every catalog lesson is already admitted and currently mastered
- **WHEN** the learner views the guided curriculum panel
- **THEN** it says that all lessons are admitted and guided practice continues as review
- **AND** it does not display a nonexistent next lesson or an actionable mastery blocker

