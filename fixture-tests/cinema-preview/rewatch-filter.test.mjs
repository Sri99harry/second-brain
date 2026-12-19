import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const context={}; context.globalThis=context;
vm.runInNewContext(readFileSync(new URL("../../cinema-library-demo/library-lib.js",import.meta.url),"utf8"),context);
const L=context.CinemaLibrary;
test("Want to Rewatch is an independent, removable library filter",()=>{
  const titles=L.normalizeData({titles:[{id:"a",name:"A",wantToRewatch:true},{id:"b",name:"B",wantToRewatch:false}]}).titles;
  const filters=L.defaultFilters(); filters.wantToRewatch=true;
  assert.deepEqual(Array.from(L.filterTitles(titles,filters),x=>x.id),["a"]);
  assert.ok(L.activeChips(filters).some(chip=>chip.id==="wantToRewatch"));
  const cleared=L.removeChip(filters,{key:"wantToRewatch"});
  assert.equal(cleared.wantToRewatch,false);
  assert.equal(L.filterTitles(titles,cleared).length,2);
});
