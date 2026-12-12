import assert from "node:assert/strict";
import test from "node:test";
import { parsePrimeVideoId } from "../src/prime-video.js";

const COMPACT = "0ABCDEFGHIJKLMNOPQRSTUVWXY";
const GTI = "amzn1.dv.gti.0a1b2c3d-0a1b-2c3d-4e5f-0a1b2c3d4e5f";

test("reads the content ID from Prime Video links", () => {
  for (const [link, id] of [
    ["B01BLX41NG", "B01BLX41NG"],
    [` ${GTI} `, GTI],
    [`https://www.primevideo.com/detail/${COMPACT}/ref=atv_dp`, COMPACT],
    [`https://www.primevideo.com/region/na/detail/${COMPACT}?language=en`, COMPACT],
    [`https://app.primevideo.com/detail?gti=${GTI}&ref_=share`, GTI],
    ["https://www.amazon.ca/gp/video/detail/B01BLX41NG", "B01BLX41NG"],
    ["https://www.amazon.com/Some-Title/dp/B01BLX41NG/", "B01BLX41NG"]
  ]) {
    assert.equal(parsePrimeVideoId(link), id, link);
  }
});

test("refuses everything else", () => {
  for (const link of [
    "", null, 13, "hello", "B01BLX41NG&x=1",
    "http://www.primevideo.com/detail/B01BLX41NG",
    "https://primevideo.com.example.com/detail/B01BLX41NG",
    "https://notprimevideo.com/detail/B01BLX41NG",
    "https://app.primevideo.com/detail?gti=../../keypress/Home",
    "https://www.primevideo.com/storefront/home"
  ]) {
    assert.equal(parsePrimeVideoId(link), null, String(link));
  }
});
