import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { sourceSentence, wordCardPatch } from './word-card-content'
import type { CardEvent, LearningCard } from '../shared/learning-notebook'
const card:LearningCard={id:randomUUID(),title:'approach',kind:'word',goal:'',explanation:'方法；处理方式',example:'This AI example is not the original.',examplePinned:false,personal:'',question:'',status:'learning',revision:0,repetitions:0,intervalDays:0,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),nextReviewAt:new Date().toISOString()}
const dictionary={query:'approach',phonetic:'əˈprəʊtʃ',definitions:['n. 接近；方法'],englishDefinitions:['n. ideas or actions intended to deal with a problem or situation'],definitionSource:'ECDICT'}
describe('source-backed word content',()=>{
  it('extracts an exact sentence with word boundaries and regex-safe terms',()=>{
    expect(sourceSentence('Approachable people help. We need a new approach. Try it.','approach')).toBe('We need a new approach.')
    expect(sourceSentence('We use C++ here.','C++')).toBe('We use C++ here.')
    expect(sourceSentence('A laborious task.','labor')).toBeUndefined()
  })
  it('fills missing dictionary fields, preserves authored meanings and recovers actual source rather than AI examples',()=>{
    const event:CardEvent={id:randomUUID(),cardId:card.id,at:new Date().toISOString(),type:'created',note:'',snapshot:card,source:{sessionId:randomUUID(),messageId:'actual'}}
    const patch=wordCardPatch(card,[event],dictionary,()=> 'First sentence. We need a different approach to this problem.')
    expect(patch.explanation).toBeUndefined()
    expect(patch.wordDetails).toMatchObject({originalSentence:'We need a different approach to this problem.',englishDefinition:'ideas or actions intended to deal with a problem or situation',definitionSource:'ECDICT'})
    expect(wordCardPatch({...card,...patch},[event],dictionary,()=> 'changed source')).toEqual({})
    expect(wordCardPatch(card,[],dictionary,()=>undefined).wordDetails?.originalSentence).toBeUndefined()
    const authored={...card,wordDetails:{englishDefinition:'My precise sense.',definitionSource:'自己编辑',originalSentence:'Keep the original approach.'}}
    expect(wordCardPatch(authored,[event],dictionary,()=> 'other approach').wordDetails?.englishDefinition).toBe('My precise sense.')
    expect(wordCardPatch(authored,[event],dictionary,()=> 'other approach').wordDetails?.originalSentence).toBe('Keep the original approach.')
  })
})
