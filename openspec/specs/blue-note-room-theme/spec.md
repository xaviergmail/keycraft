# blue-note-room-theme Specification

## Purpose

Give KeyCraft a coherent, recognizable practice room based on the original Blue Note Room preview, with a shared design language for maintaining it.

## Requirements

### Requirement: Use the original Blue Note Room visual language
KeyCraft SHALL default to the original Blue Note Room visual language: warm ink and wine surfaces, oxblood emphasis, cream text and keys, brass accents, Georgia display type, and a narrow sans-serif interface. Fine rules, offset shadows, and subtle print texture SHALL support the jazz-program layout without obscuring its controls.

#### Scenario: Recognize the original room on entry
- **WHEN** a learner opens KeyCraft
- **THEN** the masthead shows KeyCraft with the circular brass K and Blue Note Room label above the ruled practice routes
- **AND** the numbered set list, wine cue surface, piano, and progress card read as one program, not a different theme from the follow-up previews

### Requirement: Lead with the actual drill cue
The exercise stage SHALL lead with the real ready, exercise, or results content. It SHALL omit “The next note is waiting.” without a substitute decorative headline or reserved space. During play the prompt SHALL be the dominant heading in the cue card, with the session context and actionable feedback adjacent.

#### Scenario: Start and play a scale drill
- **WHEN** a learner starts a scale drill and reaches the scored prompt
- **THEN** the actual prompt, instruction or feedback, round, run type, points, and combo reflect the current exercise rather than the sample scene
- **AND** the cue and the piano are visually connected, with the reached and current stages discernible without revealing unplayed answers

### Requirement: Keep the exercise central as the layout reflows
The desktop layout SHALL place the real curriculum set list left, the drill and piano center, and progress right. At intermediate widths the support rails SHALL stack beside the drill. At phone widths the drill and piano SHALL precede progress and the full curriculum, with the primary practice routes still available above them.

#### Scenario: Choose a route and practice at phone width
- **WHEN** a learner opens a narrow phone viewport and starts Just Practice or a Free Play drill
- **THEN** the real route controls, cue, and playable keyboard are reachable without page-wide horizontal scrolling or traversing the full catalog before the exercise
- **AND** the piano and wide history values can scroll within their own regions, with a meaningful keyboard focus order and visible focus

### Requirement: Share visual treatments across the trainer
Common controls, headings, cards, status labels, and progress indicators SHALL use the same visual roles across ready, playing, results, and supporting views. The live, worked-example, and continuation keyboards SHALL share the same cream and dark key treatment, with distinguishable held, latched, target, and focus states where applicable.

#### Scenario: Move from a worked example to live practice and results
- **WHEN** a learner uses the teaching dialog, proceeds to the live piano, then reaches an exercise summary and its playable continuation
- **THEN** all three keyboards use the same key geometry and state vocabulary, and the dialogs, chart, and controls retain the room's visual language
- **AND** the full named keyboard, native dialog dismissal and focus, and readable chart values remain available

### Requirement: Style live data and real controls only
The theme SHALL present existing KeyCraft controls and state rather than sample values or nonfunctional actions. It SHALL preserve guided and Free Play routing, input, teaching and hints, scoring and progress, speech and offline controls, and the accessibility of feedback without depending on color or speech alone.

#### Scenario: Use real lesson and progress controls
- **WHEN** a learner browses Free Play, starts a spelled-key drill, uses the hint or Theory Lens, and completes or skips a round
- **THEN** the existing catalog and score scopes, disclosure and help behavior, input feedback, and saved progress remain intact
- **AND** the set list reflects the live lesson, progress reflects actual rank, XP, and clears, and hardware, voice, and offline indicators report actual state
- **AND** no fake profile, placeholder Help, sample scores, or new notation reveal is shipped

### Requirement: Document the design language for contributors
`AGENTS.md` SHALL identify original preview 03 as the design reference and explain the maintained palette roles, typography, composition, reusable styling and component conventions, and interactive states. The guidance SHALL remain useful without the preview gallery and shall describe applying the language to new surfaces rather than copying preview markup or data.

#### Scenario: Extend a practice surface from a clean checkout
- **WHEN** a contributor updates a drill card or control without a local preview gallery
- **THEN** repository guidance identifies the shared styles and existing components to reuse, the expected visual hierarchy, and the focus, contrast, responsive, and state cues to verify

### Requirement: Keep Blue Note Room available offline
The theme SHALL load from bundled assets without external fonts or other new remote dependencies. The page's browser chrome, install colors, and existing app icons SHALL share the room's palette without changing install identity, URLs, or offline update behavior.

#### Scenario: Reopen a completed release offline
- **GIVEN** a learner has loaded a complete themed release and offline practice is ready
- **WHEN** they reload the site or launch the installed app without a network connection
- **THEN** the themed page and practice controls remain usable with the same progress and app scope
- **AND** no preview gallery is needed at runtime or packaged in the site
