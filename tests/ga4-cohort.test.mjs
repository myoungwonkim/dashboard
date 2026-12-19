import test from 'node:test';
import assert from 'node:assert/strict';
import {cohortAbsoluteRange,cohortReportBody,eachDayInclusive,parseCohortReport,retentionTotals,weightedRateAt} from '../lib/ga4-cohort.mts';

test('cohort absolute range uses picker dates when present',()=>{
 assert.deepEqual(cohortAbsoluteRange({app:'bazi',days:7,startDate:'2024-01-01',endDate:'2024-01-07',country:'all',os:'all'}),{startDate:'2024-01-01',endDate:'2024-01-07'});
});

test('eachDayInclusive lists every day',()=>{
 assert.deepEqual(eachDayInclusive('2024-01-01','2024-01-03'),['2024-01-01','2024-01-02','2024-01-03']);
});

test('cohort body uses retention expression and single-day cohorts',()=>{
 const body=cohortReportBody({app:'bazi',days:30,startDate:'2024-01-01',endDate:'2024-01-30',country:'all',os:'android'});
 assert.equal(body.cohortSpec.cohortsRange.granularity,'DAILY');
 assert.ok(body.cohortSpec.cohorts.length<=14);
 assert.equal(body.cohortSpec.cohorts[0].dateRange.startDate,body.cohortSpec.cohorts[0].dateRange.endDate);
 assert.equal(body.cohortSpec.cohortsRange.endOffset,14);
 assert.equal(body.metrics[2].expression,'cohortActiveUsers/cohortTotalUsers');
 assert.ok(body.dimensionFilter.andGroup.expressions.some(e=>e.filter?.fieldName==='operatingSystem'));
 assert.deepEqual(body.dimensionFilter.andGroup.expressions[0].filter.inListFilter.values,['Android','iOS']);
 const web=cohortReportBody({app:'ua-lab',days:30,startDate:'2024-01-01',endDate:'2024-01-30',country:'all',os:'all',channel:'web'});
 assert.deepEqual(web.dimensionFilter.andGroup.expressions[0].filter.inListFilter.values,['web']);
});

test('parseCohortReport builds matrix and averages',()=>{
 const data=parseCohortReport({
  dimensionHeaders:[{name:'cohort'},{name:'cohortNthDay'}],
  metricHeaders:[{name:'cohortActiveUsers'},{name:'cohortTotalUsers'},{name:'cohortRetentionRate'}],
  rows:[
   {dimensionValues:[{value:'2024-01-01'},{value:'0000'}],metricValues:[{value:'100'},{value:'100'},{value:'1'}]},
   {dimensionValues:[{value:'2024-01-01'},{value:'0001'}],metricValues:[{value:'40'},{value:'100'},{value:'0.4'}]},
   {dimensionValues:[{value:'2024-01-01'},{value:'0007'}],metricValues:[{value:'20'},{value:'100'},{value:'0.2'}]},
   {dimensionValues:[{value:'2024-01-02'},{value:'0000'}],metricValues:[{value:'50'},{value:'50'},{value:'1'}]},
   {dimensionValues:[{value:'2024-01-02'},{value:'0001'}],metricValues:[{value:'25'},{value:'50'},{value:'0.5'}]},
  ],
 });
 assert.equal(data.rows.length,2);
 assert.equal(data.rows[0].users,100);
 // Weighted by cohort size: (0.4*100 + 0.5*50) / 150
 assert.equal(data.summary.d1,65/150);
 assert.equal(data.summary.d7,0.2);
 assert.equal(data.summary.d30,null);
 const totals=retentionTotals(data.rows,[0,1,7]);
 assert.equal(totals.users,150);
 assert.equal(totals.rates[0],1);
 assert.equal(totals.rates[1],65/150);
 assert.equal(weightedRateAt(data.rows,7),0.2);
});
