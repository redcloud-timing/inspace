import type { MethodArticle, MethodContent } from './methodology'

const sources = {
  strands: { title: 'Paul Nation · The four strands (2007)', url: 'https://openaccess.wgtn.ac.nz/articles/journal_contribution/The_four_strands/12552167' },
  retrieval: { title: 'The Learning Scientists · Retrieval Practice', url: 'https://www.learningscientists.org/blog/2016/6/23-1' },
  spacing: { title: 'The Learning Scientists · Spaced Practice', url: 'https://www.learningscientists.org/blog/2016/7/21-1' },
  reading: { title: 'British Council · Extensive reading', url: 'https://www.teachingenglish.org.uk/professional-development/teachers/knowing-subject/extensive-reading' },
  graded: { title: 'Oxford University Press · Extensive reading beyond the classroom', url: 'https://teachingenglishwithoxford.oup.com/2017/07/18/extensive-reading-the-key-to-language-learning-beyond-the-classroom/' },
  sounds: { title: 'British Council · How can I improve my English pronunciation?', url: 'https://learnenglish.britishcouncil.org/level/improve-your-english-level/how-can-i-improve-my-english-pronunciation' },
  chunks: { title: 'Cambridge Papers in ELT · Learning language in chunks (2019)', url: 'https://www.cambridge.org/us/files/3815/6941/9472/CambridgePapersInELT_Chunks_2019_ONLINE.pdf' },
  chunkExamples: { title: 'Cambridge Dictionary · Chunks', url: 'https://dictionary.cambridge.org/us/grammar/british-grammar/chunks' },
  fluency: { title: 'New Zealand Ministry of Education · Classroom techniques: 4/3/2', url: 'https://newzealandcurriculum.tahurangi.education.govt.nz/classroom-techniques---4-3-2/5637169469.p' },
  grammar: { title: 'British Council · How to improve your English grammar', url: 'https://learnenglish.britishcouncil.org/level/improve-your-english-level/how-improve-your-english-grammar' },
  communication: { title: 'British Council · Six tips for speaking English internationally', url: 'https://learnenglish.britishcouncil.org/level/improve-your-english-level/six-tips-speaking-english-internationally' },
  anxiety: { title: 'British Council · How to reduce anxiety when speaking English', url: 'https://learnenglish.britishcouncil.org/english-levels/improve-your-english-level/how-reduce-anxiety-when-speaking-english' },
  writing: { title: 'British Council · How to improve your English writing skills', url: 'https://www.britishcouncil.in/blog/how-improve-your-english-writing-skills' },
  feedback: { title: 'Lyster, Saito & Sato · Oral corrective feedback in second language classrooms (2013)', url: 'https://www.cambridge.org/core/journals/language-teaching/article/abs/oral-corrective-feedback-in-second-language-classrooms/B33FC71C12A1317DCA0CE704B7B0BC00' },
  busy: { title: 'British Council · Five tips for busy learners: listening and speaking', url: 'https://learnenglish.britishcouncil.org/english-levels/improve-your-english-level/five-tips-busy-learners-listening-speaking' }
}

function article(id: string, content: MethodContent): MethodArticle {
  return { ...content, id: `method-${id}`, origin: 'builtin', updatedAt: '2026-10-17T00:00:00.000Z', pinned: false, notes: '', revision: 0 }
}

/** Original Chinese guides, not copies/translations of source articles. Exercises are editorial applications. */
export const builtinMethods: MethodArticle[] = [
  article('four-strands', {
    title: '学习别只剩背单词：检查你的四条主线', category: '计划与习惯',
    summary: '听读、说写、专门学习和流利度练习，都要在一段时间里有自己的位置。', sources: [sources.strands],
    body: `## 资料中的原则
Nation 用四条主线检查课程的平衡：理解信息的听读、传递信息的说写、专门关注语言形式，以及把已知语言用得更顺。大致均衡是设计框架，不是要求每天精确切成四份。

## 可以怎样试
回看过去一周：有没有真正读懂或听懂内容？有没有表达自己的意思？有没有处理具体词句问题？有没有用熟悉内容练顺畅？找出缺的一项，再补一小段活动。

## 在 SpeakHub 里做一次
今天先听一小段视频，解释它在讲什么；挑一句弄懂表达；最后不看原文说说自己的经历。这个组合是编辑整理的实践方案，并非论文规定的固定流程。

## 留意什么
学习时间很多但输出很少，可以增加说写；每次聊天都只用相同的简单表达，可以补充输入和专门学习。不要只用卡片数量衡量一周的收获。`
  }),
  article('retrieval', {
    title: '先试着想起来，再打开答案', category: '记忆与词汇',
    summary: '把“看着很熟”变成一次真正的回忆，并在尝试后核对。', sources: [sources.retrieval],
    body: `## 资料中的原则
提取练习强调隔一段时间后，从记忆中主动找回学过的内容。一直看着解释重读，与合上解释后自己想，是不同的活动；核对反馈能帮助修正遗漏。

## 可以怎样试
看到一张词汇卡，先解释意思，再说一个新句子。看到表达卡，先想它适合什么场景，再换一个人物或时间使用。最后打开解释检查，必要时重新学习。

## 在 SpeakHub 里做一次
点击卡片的“再回忆一次”，先不看释义和例句。如果需要继续弄懂，就点小 AI 按钮，请它给一个生活场景，让你先尝试回答。

## 留意什么
照着刚展示的例句复述，不等于隔天独立想起。想不出来时可以看提示再学，不必把每次回忆变成考试。`
  }),
  article('spacing', {
    title: '把复习分散到不同日子', category: '记忆与词汇',
    summary: '同样的练习时间，分开使用；每次回来都尝试回忆，而非只浏览。', sources: [sources.spacing],
    body: `## 资料中的原则
间隔练习把学习分散在较长时间里，而不是集中突击。安排复习时，也可以加入主动回忆；间隔和提取是两件可以组合使用的事。

## 可以怎样试
今天学一个表达，之后在不同日期再试用。每次先凭记忆说，再核对。忘记时缩短间隔并重新理解；能独立使用后再拉开时间。不存在对所有内容、所有人都最好的唯一间隔表。

## 在 SpeakHub 里做一次
从今天的一小组到期卡片开始，按真实感受自评。软件目前的十分钟、一天、至少三天及逐步延长，是透明的初版安排规则，不是个体遗忘曲线测量。

## 留意什么
复习的目标是稍后仍能使用。偶尔错过一天，可以继续少量练习，无须先“还完欠债”才能接触新内容。`
  }),
  article('chunks', {
    title: '把单词放回搭配和句块里', category: '记忆与词汇',
    summary: '除了词义，还记住常见组合、使用场景和能替换的位置。', sources: [sources.chunks, sources.chunkExamples],
    body: `## 资料中的原则
语言里有大量经常一起出现的组合。学习这些句块，需要同时关注意思、形式和语境；听读时能认出，与说写时能主动用出，也值得分别练习。

## 可以怎样试
遇到 useful，不只记“有用的”，还观察 find something useful 或 useful for doing something。保留来源中的一小段组合，再换成与你有关的对象。这里的例子是编辑自拟。

## 在 SpeakHub 里做一次
从原句收藏一个表达，在解释里写适用场景，在例句里保留自然用法。点 AI，请它比较两种搭配，并让你替换一个位置造句。

## 留意什么
句块不是越长越好。选择经常能用、意思明确的组合；不要把脱离语境的一整段漂亮文章都当成必须背下的材料。`
  }),
  article('easy-reading', {
    title: '泛读选容易而有趣的内容', category: '阅读与写作',
    summary: '给自己一部分不必逐词查字典、能连续理解的阅读。', sources: [sources.reading, sources.graded],
    body: `## 资料中的原则
泛读强调大量阅读容易理解、愿意读下去的材料，主要关注内容。它与少量材料上的细读互补。分级读物可以帮助匹配难度，不需要一开始就用艰深原著证明水平。

## 可以怎样试
试读几段：如果不断停下查词，换容易一些的材料；如果能跟住情节而且想继续，就保留。先允许自己跳过不影响主线的陌生词，读完再选少量值得留下的内容。

## 在 SpeakHub 里做一次
读完一个短故事，留一个你愿意谈的问题；用自己的话讲主要事件，再把真正想使用的表达收进卡片。

## 留意什么
泛读不要求每页都产出一堆笔记。连续阅读本身就是活动；难度可以随着理解和兴趣调整。`
  }),
  article('listen-notice', {
    title: '精听：找到“认识却没听出来”的地方', category: '听力与发音',
    summary: '先听、再对照原文，分清是声音识别、词义还是句子理解出了问题。', sources: [sources.sounds],
    body: `## 资料中的原则
British Council 建议用短音频听写，再与原文对照，留意具体声音特征。慢放可作为辅助，随后再练习相应的说法。

## 可以怎样试
选一个短片段，先听大意，再记下确定听到的词。对照字幕，把漏听分成“词不认识”“认识但没认出声音”“词都懂却没理解关系”。每次只解决一两个问题。

## 在 SpeakHub 里做一次
视频先盲听，再进入精听核对。留意重音、弱读与词间衔接；理解后重新关闭原文听一次。上述步骤是编辑整理的练习顺序。

## 留意什么
不要把看字幕后的熟悉感当作第一次听懂。重复很多遍仍无法理解时，可以换短一点或容易一点的材料。`
  }),
  article('record-compare', {
    title: '跟读之后，录一遍，再脱稿说一遍', category: '听力与发音',
    summary: '模仿关注声音，脱稿表达检查自己能否组织意思。', sources: [sources.busy],
    body: `## 资料中的原则
British Council 的忙碌学习者建议包含自言自语、使用新短语，以及录音回听，观察可以改善的地方。录下来能让转瞬即逝的口语变得可检查。

## 可以怎样试
先理解一句话，再模仿它的节奏，录下自己的版本。接着关掉原文，用相同意思说一件自己的事。第二遍不必与原句一模一样。

## 在 SpeakHub 里做一次
用视频跟读的原声与录音回听，选择一个最明显的问题再试一次；最后点卡片的 AI 按钮，把这个表达带进一个新情境。

## 留意什么
“能跟上”不等于能自由表达。这个从模仿到脱稿的组合是编辑设计，并不意味着跟读能单独解决所有听说问题。`
  }),
  article('intelligibility', {
    title: '发音先服务于听懂与被听懂', category: '听力与发音',
    summary: '优先处理影响理解的声音、重音和节奏，避免只追求像某一种口音。', sources: [sources.communication],
    body: `## 资料中的原则
国际交流的重点是让意思抵达对方。British Council 提醒学习者注意词的发音、重音、连读以及句子里的信息重点，也鼓励用清楚的常见表达检查理解。

## 可以怎样试
录一小段话，选一个让意思容易混淆的地方练习。练词时放回句子，检查关键内容是否突出。一次集中改善一个问题，比同时纠正所有细节更容易执行。

## 在 SpeakHub 里做一次
回听自己的录音和原声，先比较关键词是否清楚。需要时使用发音评测作线索，再由实际回听确认。

## 留意什么
文字转写成功不等于所有声音都准确；转写失败也可能来自设备或识别误差。通过文字聊天的 AI 没听到真实音频时，不能据此评定发音。`
  }),
  article('repeat-speaking', {
    title: '4／3／2：把熟悉的话题说得更顺', category: '口语与交流',
    summary: '重复讲相同内容，逐轮缩短时间，把注意力放在连贯传达。', sources: [sources.fluency],
    body: `## 资料中的原则
4／3／2 活动让学习者向不同听者重复一段短讲，依次使用四分钟、三分钟、两分钟。它利用熟悉内容练习流利表达；所引教育资源以另一目标语言举例，活动可作为英语练习的参考。

## 可以怎样试
先选自己能说清的话题，例如一次周末出行。保留主要内容，连续讲三轮。起步时也可以用更短时间，但这是调整版。目标是减少组织上的卡顿，不是把声音越来越快地挤出来。

## 在 SpeakHub 里做一次
向 AI 提出“同一件事让我讲三遍，每遍后只给一个建议”。自行计时，最后用一个新问题检查能否灵活回应。

## 留意什么
不会的内容应先理解和补充。时间压力太大时放宽限制；练顺一段话，也不代表已经掌握所有相似情境。`
  }),
  article('repair-communication', {
    title: '卡住时也能继续：练澄清与换一种说法', category: '口语与交流',
    summary: '忘词、没听懂和理解有偏差，都是可以练习的交流环节。', sources: [sources.anxiety],
    body: `## 资料中的原则
提前准备遇到交流困难时的处理方式，可以帮助自己继续参与。British Council 举例建议用描述、近义表达和请求重说等方式应对忘词或没听懂。

## 可以怎样试
自拟两个救场句：Could you explain the last part? 或 I mean the thing we use to… 然后做小练习：不直接说出一个物品的名称，只描述用途，让对方猜。

## 在 SpeakHub 里做一次
点卡片的 AI 按钮，请它扮演一位有耐心的交流对象。遇到陌生词时先用简单词说明，而不是立刻看翻译；确认理解后再补充准确表达。

## 留意什么
能修复误解也是交流能力。救场句应帮助你继续表达，不必把每次停顿都判为失败。`
  }),
  article('grammar-in-use', {
    title: '语法从一个真实表达问题开始', category: '语法与反馈',
    summary: '理解规则、注意实例、自己使用，再检查同一个问题。', sources: [sources.grammar],
    body: `## 资料中的原则
语法学习可以结合练习、真实阅读中的观察、查证和实际使用。British Council 也建议记录较完整的短语，让新词与常见结构一起进入学习。

## 可以怎样试
从“我昨天去了”与“我经常去”这样的意义区别开始，找两个清楚的例句，归纳当前够用的规则。随后用自己的经历各说一句，再请对方指出差别。

## 在 SpeakHub 里做一次
把复盘里反复出现的问题记成语法卡，学习目标写成“能说明过去发生的事”。用 AI 按钮请求两个新场景，自己先答，再看反馈。

## 留意什么
能解释术语与能在聊天中使用是不同任务。不必一次囊括规则的所有例外，也不要仅靠背一条纠正后的句子判断掌握。`
  }),
  article('feedback-loop', {
    title: '收到纠错后，把话重新说出来', category: '语法与反馈',
    summary: '让反馈成为下一次尝试的起点，而不只是收下一份更漂亮的答案。', sources: [sources.feedback],
    body: `## 资料中的原则
二语课堂的口头纠错研究讨论了不同反馈方式及其效果，效果会受到学习者、教学情境和反馈形式等因素影响。不能把一种纠错方式当成对所有人都最佳的方案。

## 可以怎样试
下面是编辑整理的反馈循环：先表达完整意思；选一个值得改的问题；理解为什么改；不看答案再说一遍；隔天换情境重试。每次只追踪少量问题，给自己真正使用的机会。

## 在 SpeakHub 里做一次
复盘后挑一条与你目标相关的建议存卡。点 AI，请它先问问题，再让你修改自己的答案，而不是开场就给整段范文。

## 留意什么
课堂研究不能保证网页 AI 的每条纠错都正确。不确定的解释要核对语法或词典来源，原句和修改理由都值得保留。`
  }),
  article('write-revise', {
    title: '写一段真实需要的文字，再改一个重点', category: '阅读与写作',
    summary: '从邮件、日记或短说明开始，把阅读范例和修改连接起来。', sources: [sources.writing],
    body: `## 资料中的原则
British Council 建议按自己想写的文体阅读范例，观察结构与用语，也可以通过经常写日记建立习惯。写作涉及内容、组织、词汇和语法等多个层面。

## 可以怎样试
先明确读者和目的：是给朋友说明计划，还是向同事解释进展？写一个短初稿，再看相同文体的范例。只选一个重点修改，例如段落顺序或理由是否清楚，保留自己的意思。

## 在 SpeakHub 里做一次
把草稿带入文字对话，请 AI 提一个读者可能不懂的问题。自己先修改，再把反复用得上的表达做成卡片。

## 留意什么
直接采用整段代写，不能检查自己是否会组织语言。保留修改前后版本，过几天尝试写一个新主题。`
  }),
  article('small-goals', {
    title: '把“我要学好英语”变成今天做得完的一件事', category: '计划与习惯',
    summary: '目标小到可以开始，又能看见自己完成了什么。', sources: [sources.anxiety, sources.busy],
    body: `## 资料中的原则
British Council 建议从有一点挑战、但可以完成的小目标开始，也提供把听说练习放进日常空档的方式。目标可以逐步提高难度，不需要等完美才行动。

## 可以怎样试
下面是编辑整理的一周试验：选定一个固定时机，做一次短听力或复习一张卡，再说一句与自己有关的话。忙碌时保留最小版本，空闲时延长。结束后记一句：今天哪里比上次清楚？

## 在 SpeakHub 里做一次
先使用三分钟预算，完成后就允许结束；把最有帮助的方法置顶，写下“我下次准备怎样做”。一周后依据实际体验保留或调整它。

## 留意什么
方法是用来帮助行动的。收藏了很多文章却没试过时，先挑一个具体动作实践，不必继续寻找一套完美体系。`
  })
]
