import assert from "node:assert/strict";
import test from "node:test";
import { matchGooglePlaceName, placeNameSimilarity } from "../lib/place-name-match";

const venue = { name: "Bar El Rincón Viejo", lat: 37.383, lng: -6.0035 };

test("nombre Google distinto pero hostelería a pocos metros: se acepta (nombre OSM antiguo)", () => {
  const match = matchGooglePlaceName(venue, [
    { displayName: "La Azotea de Triana", lat: 37.3831, lng: -6.0034, types: ["restaurant", "bar"] }
  ]);
  assert.equal(match?.googleName, "La Azotea de Triana");
  assert.ok((match?.distanceMeters ?? 999) <= 60);
});

test("candidato lejos (>60 m) se rechaza aunque sea hostelería", () => {
  const match = matchGooglePlaceName(venue, [
    { displayName: "Otro Bar", lat: 37.3845, lng: -6.0035, types: ["bar"] }
  ]);
  assert.equal(match, null);
});

test("cercano pero no hostelería y nombre distinto: se rechaza", () => {
  const match = matchGooglePlaceName(venue, [
    { displayName: "Farmacia Central", lat: 37.38305, lng: -6.0035, types: ["pharmacy"] }
  ]);
  assert.equal(match, null);
});

test("cercano, no hostelería, pero nombre parecido: se acepta", () => {
  const match = matchGooglePlaceName(venue, [
    { displayName: "Rincón Viejo", lat: 37.38305, lng: -6.0035, types: ["point_of_interest"] }
  ]);
  assert.equal(match?.googleName, "Rincón Viejo");
});

test("entre dos fiables gana el más cercano", () => {
  const match = matchGooglePlaceName(venue, [
    { displayName: "Bar Lejano", lat: 37.3834, lng: -6.0035, types: ["bar"] },
    { displayName: "Bar Cercano", lat: 37.38305, lng: -6.0035, types: ["cafe"] }
  ]);
  assert.equal(match?.googleName, "Bar Cercano");
});

test("sin candidatos: null y se conserva OSM", () => {
  assert.equal(matchGooglePlaceName(venue, []), null);
});

test("similitud ignora acentos y palabras genéricas", () => {
  assert.equal(placeNameSimilarity("Bar El Rincón", "Rincon"), 1);
  assert.equal(placeNameSimilarity("Bar El Rincón", "La Azotea"), 0);
});
