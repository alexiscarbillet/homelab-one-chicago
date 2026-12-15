import { listOrderedEpisodes } from "./catalog.js";
import { launchRokuChannel, pressRokuOk, queryRokuPlayer } from "./roku.js";

// Opens the next episode of the household's order when the one launched from the app ends.
//
// The Roku gives the player's state and position, but neither the episode nor its length: the app
// only follows an episode it launched itself, and the length comes from the imported season page.
// Kept in memory: a restart of the app ends it, and nothing opens on the TV without a launch first.

const POLL_MS = 5000;
const COUNTDOWN_MS = 15000;
const START_GRACE_MS = 20000; // the previous video can still be reported just after a launch
const START_LIMIT_MS = 10 * 60000; // choosing a profile on the TV takes a while
// The end is seen when the player closes or starts another video, never from the position alone: the
// position can run minutes past the listed length (45:46 seen on 2026-12-15).
const NEAR_END = 0.95;
const NEAR_END_UNKNOWN_SECONDS = 35 * 60; // an episode without a known length
const RESTART_SECONDS = 120; // a position this low after a higher one is another video
const MAX_MISSES = 6;
const MAX_AWAY = 3; // the TV's own menu shows up as another app for a few seconds
const MAX_IN_A_ROW = 4; // somebody asleep should not find half a season marked as watched

const label = ({ seriesName, season, number }) =>
  `${seriesName} S${String(season).padStart(2, "0")}E${String(number).padStart(2, "0")}`;
const brief = (episode) => episode && { id: episode.id, label: label(episode), name: episode.name };

export function createAutoplay({ database, rokuConfig, fetchImpl, clock, onError = () => {} }) {
  let session = null;
  let message = null;
  let timer = null;
  let ticking = false;

  const now = () => clock().getTime();

  function stop(reason = null) {
    session = null;
    message = reason;
    clearTimeout(timer);
  }

  function schedule() {
    clearTimeout(timer);
    if (!session) return;
    timer = setTimeout(async () => {
      await tick();
      schedule();
    }, POLL_MS);
    timer.unref();
  }

  function begin(episode, count) {
    message = null;
    session = {
      episode, count, phase: "starting", since: now(),
      position: null, paused: false, misses: 0, away: 0, okPressed: false, next: null, nextAt: null
    };
  }

  const isNearEnd = ({ episode, position }) => position !== null &&
    position >= (episode.primeVideoSeconds ? episode.primeVideoSeconds * NEAR_END : NEAR_END_UNKNOWN_SECONDS);

  function finish() {
    const { episode, count } = session;
    database.prepare("UPDATE episodes SET watched_at = ? WHERE tvmaze_id = ? AND watched_at IS NULL")
      .run(clock().toISOString(), episode.id);
    const episodes = listOrderedEpisodes(database);
    const place = episodes.findIndex(({ id }) => id === episode.id);
    const next = episodes.slice(place + 1).find(({ watchedAt }) => watchedAt === null);
    const done = `${label(episode)} is marked as watched.`;
    if (!next) return stop(`${done} It was the last one.`);
    if (next.watchBefore.length > 0) {
      return stop(`${done} Watch ${next.watchBefore.join(", then ")} before ${label(next)}.`);
    }
    if (!next.primeVideoId) return stop(`${done} ${label(next)} has no Prime Video link yet.`);
    if (count >= MAX_IN_A_ROW) {
      return stop(`${done} Still there? ${count} episodes played in a row: press Play on Roku for the next one.`);
    }
    session.phase = "countdown";
    session.next = next;
    session.nextAt = now() + COUNTDOWN_MS;
  }

  async function openNext() {
    const current = session;
    const { next, count } = current;
    const { inChannel, reachable } = await queryRokuPlayer(rokuConfig, fetchImpl);
    if (session !== current) return;
    if (!reachable || !inChannel) {
      return stop(`${rokuConfig.channelName} was closed on the TV: ${label(next)} was not opened.`);
    }
    await launchRokuChannel(rokuConfig, fetchImpl, next.primeVideoId);
    // Cancelled while the Roku was answering: do not follow it.
    if (session === current) begin(next, count + 1);
  }

  async function follow() {
    const current = session;
    const player = await queryRokuPlayer(rokuConfig, fetchImpl);
    if (session !== current) return;
    if (!player.reachable) {
      current.misses += 1;
      if (current.misses >= MAX_MISSES) stop("The TV does not answer any more: autoplay stopped.");
      return;
    }
    current.misses = 0;
    const elapsed = now() - current.since;

    if (current.phase === "starting") {
      if (elapsed < START_GRACE_MS) return;
      const started = player.playing && player.seconds !== null &&
        // After an automatic launch, a position near the end is still the previous episode.
        !(current.count > 1 && isNearEnd({ ...current, position: player.seconds }));
      if (started) {
        current.phase = "watching";
      } else {
        // Prime Video asks "Who's watching?" at every launch, with the last profile highlighted.
        // After an automatic launch nobody holds the remote: accept it, once, and only when nothing
        // plays or loads. After a launch by hand, somebody may be choosing another profile.
        if (current.count > 1 && !current.okPressed && player.inChannel && player.idle) {
          current.okPressed = true;
          await pressRokuOk(rokuConfig, fetchImpl);
          return;
        }
        if (elapsed > START_LIMIT_MS) stop(`${label(current.episode)} did not start on the TV: autoplay stopped.`);
        return;
      }
    }

    if (!player.inChannel) {
      current.away += 1;
      if (current.away < MAX_AWAY) return;
      return stop(`${rokuConfig.channelName} was closed on the TV: autoplay stopped.`);
    }
    current.away = 0;
    if (!player.playing || player.seconds === null) {
      // Back on the channel's own pages: the episode ended, or somebody left it.
      return isNearEnd(current) ? finish()
        : stop(`${label(current.episode)} was closed before its end: autoplay stopped.`);
    }
    if (current.position !== null && current.position > RESTART_SECONDS + 60 && player.seconds < RESTART_SECONDS) {
      return isNearEnd(current) ? finish()
        : stop("Another video started on the TV: autoplay stopped.");
    }
    current.position = player.seconds;
    current.paused = player.paused;
  }

  async function tick() {
    if (!session || ticking) return;
    ticking = true;
    try {
      if (session.phase === "countdown") {
        if (now() >= session.nextAt) await openNext();
      } else {
        await follow();
      }
    } catch (error) {
      onError(error);
      stop("The next episode could not be opened: autoplay stopped.");
    } finally {
      ticking = false;
    }
  }

  return {
    start(episode) {
      begin(episode, 1);
      schedule();
    },
    stop,
    tick,
    status() {
      if (!session) return { active: false, message };
      const { episode, phase, position, paused, next, nextAt } = session;
      return {
        active: true,
        phase,
        paused,
        episode: brief(episode),
        seconds: position,
        length: episode.primeVideoSeconds ?? null,
        next: brief(next),
        nextInSeconds: nextAt === null ? null : Math.max(0, Math.ceil((nextAt - now()) / 1000)),
        message: null
      };
    }
  };
}
