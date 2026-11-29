<script lang="ts">
  import { midiName, pc } from './domain.ts';

  interface Props {
    label: string;
    keys: { held: ReadonlySet<number>; latched: ReadonlySet<number> };
    targets?: readonly number[];
    play: (note: number) => void;
  }
  let { label, keys, targets = [], play }: Props = $props();
  const id = $props.id();
  const heldId = `${id}-held`;
  const targetId = `${id}-target`;
  const heldTargetIds = `${heldId} ${targetId}`;

  const blackPitches = new Set([1, 3, 6, 8, 10]);
  let whiteIndex = 0;
  const layout = Array.from({ length: 36 }, (_, i) => {
    const note = i + 48;
    const black = blackPitches.has(pc(note));
    const index = black ? whiteIndex - 0.31 : whiteIndex++;
    return { note, name: midiName(note), black, index };
  });
</script>

<div class="piano-scroll">
  <div class="piano" role="group" aria-label={label}>
    {#each layout as key (key.note)}
      {@const held = keys.held.has(key.note)}
      {@const target = targets.includes(key.note)}
      <button
        type="button"
        data-note={key.note}
        class:black={key.black}
        class:held
        class:target
        style:left={`${key.index * 100 / 21}%`}
        aria-label={key.name}
        aria-describedby={held ? (target ? heldTargetIds : heldId) : target ? targetId : undefined}
        aria-pressed={keys.latched.has(key.note)}
        onclick={() => play(key.note)}
      ><span>{key.name}</span></button>
    {/each}
  </div>
</div>
<span id={heldId} hidden>Held</span>
<span id={targetId} hidden>Example target</span>

<style>
  .piano-scroll {
    max-width: 100%;
    overflow-x: auto;
    padding: 6px 5px 8px;
    background: var(--key-bed);
    border: 1px solid var(--border);
    box-shadow: var(--print-shadow);
    scrollbar-color: var(--brass) var(--ink);
  }
  .piano { position: relative; min-width: 39rem; height: 8.5rem; }
  button {
    --bevel: var(--key-white-bevel);
    --target-bar: var(--oxblood);
    position: absolute; top: 0; bottom: 0; width: calc(100% / 21); min-width: 0;
    padding: 0 .1rem .45rem; border: 1px solid var(--key-white-edge); border-radius: 0 0 .25rem .25rem;
    display: flex; flex-direction: column; justify-content: end; align-items: center;
    background: var(--key-white); color: var(--key-white-ink); font-size: .68rem; font-weight: 700;
    white-space: nowrap; box-shadow: var(--bevel);
  }
  .black {
    --bevel: var(--key-black-bevel);
    --target-bar: var(--focus);
    z-index: 1; bottom: 38%; width: calc(62% / 21); background: var(--key-black); color: var(--cream);
    border-color: var(--key-black-edge); padding: 0 0 .32rem; font-size: .625rem;
  }
  button:not(.held):hover { border-color: var(--brass); }
  .held {
    --bevel: inset 0 3px var(--ink);
    --target-bar: var(--focus);
    background: var(--key-held);
    color: var(--cream);
    border: 2px solid var(--focus);
  }
  .target::after { content: ''; position: absolute; inset: auto 2px 1px; border-bottom: 3px solid var(--target-bar); }
  button[aria-pressed='true']::before {
    content: '';
    position: absolute;
    bottom: 1.15rem;
    width: .33rem;
    height: .33rem;
    border: 1px solid currentColor;
    transform: rotate(45deg);
  }
  button:focus-visible {
    z-index: 2;
    outline-offset: 2px;
    box-shadow: var(--bevel), 0 0 0 2px var(--ink);
  }
  @media (forced-colors: active) {
    .held { border: 3px double Highlight; }
    .target::after { border-color: Highlight; }
  }
</style>
