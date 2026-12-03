import assert from "node:assert/strict";
import test from "node:test";
import userRouter from "../routers/libs/user.routers.js";
import { UserModel } from "../models/index.js";
import {
  CONNECT_ACCOUNT_SELECT,
  connectStateFromAccount,
} from "../controllers/libs/stripeConnect.ctrl.js";

const route = (method, path) =>
  userRouter.stack.find(
    (layer) => layer.route?.path === path && layer.route?.methods?.[method]
  );

test("Stripe Connect payout routes require authentication", () => {
  for (const [method, path] of [
    ["get", "/me/bartender/stripe-connect/status"],
    ["post", "/me/bartender/stripe-connect/onboarding-link"],
    ["post", "/me/bartender/stripe-connect/dashboard-link"],
  ]) {
    const layer = route(method, path);
    assert.ok(layer, `${method.toUpperCase()} ${path} is registered`);
    assert.equal(layer.route.stack[0].name, "auth");
  }
});

test("bartender profiles persist Connect state without exposing the account id", () => {
  assert.ok(UserModel.schema.path("bartenderProfile.stripeConnect.accountId"));
  assert.equal(
    UserModel.schema.path("bartenderProfile.stripeConnect.accountId").options.select,
    false
  );
  assert.ok(UserModel.schema.path("bartenderProfile.stripeConnect.payoutsEnabled"));
  assert.ok(
    UserModel.schema.indexes().some(
      ([keys, options]) =>
        keys["bartenderProfile.stripeConnect.accountId"] === 1 &&
        options.unique === true &&
        options.sparse === true
    )
  );
  const unconfigured = new UserModel({ bartenderProfile: {} });
  assert.equal(
    unconfigured.bartenderProfile.stripeConnect.accountId,
    undefined,
    "unconfigured users must not collide in the sparse unique index"
  );
});

test("Connect user lookup includes the hidden account without a parent path collision", () => {
  const projection = UserModel.findById("6ade83a982337e49ab1fad30")
    .select(CONNECT_ACCOUNT_SELECT)
    .projection();

  assert.deepEqual(projection, {
    "+bartenderProfile.stripeConnect.accountId": 1,
  });
  assert.equal(projection.bartenderProfile, undefined);
});

test("connected account status is derived from Stripe capability state", () => {
  const enabled = connectStateFromAccount({
    payouts_enabled: true,
    charges_enabled: false,
    details_submitted: true,
    requirements: { currently_due: [], past_due: [] },
  });
  assert.equal(enabled.status, "enabled");
  assert.equal(enabled.payoutsEnabled, true);

  const restricted = connectStateFromAccount({
    payouts_enabled: false,
    details_submitted: true,
    requirements: {
      disabled_reason: "requirements.past_due",
      currently_due: ["individual.verification.document"],
      past_due: ["individual.verification.document"],
    },
  });
  assert.equal(restricted.status, "restricted");
  assert.deepEqual(restricted.requirementsDue, [
    "individual.verification.document",
  ]);
});
