import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  findLidarTiles,
  intersectsBounds,
  parseLidarManifest
} from "../lib/lidar-coverage";

const manifestFixture = {
  schemaVersion: 1,
  dataset: "PNOA-LiDAR-3",
  coverageYears: "2022-2025",
  classification: "NPC02",
  crs: "EPSG:25830",
  resolutionMeters: 0.5,
  verticalDatum: "orthometric",
  source: "https://centrodedescargas.cnig.es/CentroDescargas/catalogo.do?Serie=LIDA3",
  generatedAt: "2026-12-28T00:00:00.000Z",
  tiles: [{
    id: "pnoa-npc02-test-tile",
    bounds: [230000, 4130000, 231000, 4131000],
    crs: "EPSG:25830",
    resolutionMeters: 0.5,
    classification: "NPC02",
    sourceFile: "test-NPC02.laz",
    sourceSha256: "a".repeat(64),
    urls: {
      dtm: "tiles/test.dtm.cog.tif",
      buildings: "tiles/test.buildings.cog.tif",
      vegetation: "tiles/test.vegetation.cog.tif",
      coverage: "tiles/test.coverage.cog.tif"
    }
  }]
};

describe("PNOA LiDAR third-coverage manifest", () => {
  it("accepts only NPC02, EPSG:25830 and native 0.5 m products", () => {
    const manifest = parseLidarManifest(manifestFixture);
    assert.equal(manifest.dataset, "PNOA-LiDAR-3");
    assert.equal(manifest.classification, "NPC02");
    assert.equal(manifest.tiles.length, 1);
    assert.equal(manifest.tiles[0].resolutionMeters, 0.5);
  });

  it("rejects first-coverage or provisional NPC01 products mislabeled as NPC02", () => {
    assert.throws(() => parseLidarManifest({
      ...manifestFixture,
      classification: "NPC01"
    }), /NPC02/);
    assert.throws(() => parseLidarManifest({
      ...manifestFixture,
      resolutionMeters: 5
    }), /NPC02/);
    assert.throws(() => parseLidarManifest({
      ...manifestFixture,
      crs: "EPSG:25829"
    }), /NPC02/);
  });

  it("requires a SHA-256 provenance hash and all four derived layers", () => {
    const missingHash = structuredClone(manifestFixture);
    missingHash.tiles[0].sourceSha256 = "not-a-hash";
    assert.throws(() => parseLidarManifest(missingHash), /Metadatos incompletos/);

    const missingLayer = structuredClone(manifestFixture);
    delete (missingLayer.tiles[0].urls as Record<string, string>).vegetation;
    assert.throws(() => parseLidarManifest(missingLayer), /URLs COG/);
  });

  it("selects only tiles that intersect the requested UTM bounding box", () => {
    const manifest = parseLidarManifest(manifestFixture);
    assert.equal(findLidarTiles(manifest, [230100, 4130100, 230200, 4130200]).length, 1);
    assert.equal(findLidarTiles(manifest, [231000, 4130100, 231100, 4130200]).length, 0);
    assert.equal(intersectsBounds([0, 0, 10, 10], [10, 0, 20, 10]), false);
  });
});
