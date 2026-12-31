/** Development only: handles for the runtime checks in scripts/. */
import { adapter } from './adapters';
import { commandBus } from './input/command-bus';
import { view } from './input/hands/gestures';
import { onHands, seen, startCalibration, endCalibration, useHands } from './input/hands/tracker';
import * as rig from './scene/camera-rig';
import { glowOf } from './scene/edit-glow';
import { marker } from './scene/EditMarker';
import { labelAt } from './scene/Labels';
import { pickNode, spotOf } from './scene/pick';
import { positionsMap } from './scene/positions-map';
import * as viewport from './scene/viewport';
import * as activity from './state/activity';
import * as review from './state/review';
import * as searchIndex from './state/search-index';
import { useAtlasStore } from './state/store';

Object.assign(window, {
  __atlas: {
    activity,
    adapter,
    commandBus,
    glowOf,
    hands: { onHands, seen, view, useHands, startCalibration, endCalibration },
    labelAt,
    marker,
    pickNode,
    rig,
    positionsMap,
    review,
    searchIndex,
    spotOf,
    store: useAtlasStore,
    viewport,
  },
});
