/** Development only: handles for the runtime checks in scripts/journey.js. */
import { adapter } from './adapters';
import { commandBus } from './input/command-bus';
import { view } from './input/hands/gestures';
import { onHands, seen, startCalibration, endCalibration, useHands } from './input/hands/tracker';
import * as rig from './scene/camera-rig';
import { glowOf } from './scene/edit-glow';
import { marker } from './scene/EditMarker';
import { positionsMap } from './scene/positions-map';
import * as activity from './state/activity';
import * as searchIndex from './state/search-index';
import { useAtlasStore } from './state/store';

Object.assign(window, {
  __atlas: {
    activity,
    adapter,
    commandBus,
    glowOf,
    hands: { onHands, seen, view, useHands, startCalibration, endCalibration },
    marker,
    rig,
    positionsMap,
    searchIndex,
    store: useAtlasStore,
  },
});
