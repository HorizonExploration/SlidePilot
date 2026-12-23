# 四套主题的原稿与设计依据

现有 [81 份完整讲稿](knowledge/catalog.json)，包括学术汇报 20 份、项目展示 21 份、极简组会 20 份、论文答辩 20 份。以下八份是最初的设计依据。扩充时从会议、高校和作者公开档案筛选，按原稿身份、年代、代表页及可迁移的设计方法审核，排除模板聚合站、生成式 AI 范例、论文正文和同稿变体。部分课程讲义为多页合印。以下页码按 PDF 阅读器从 1 开始计数。

原稿来源包括 [NSDI 2018](https://www.usenix.org/conference/nsdi18/technical-sessions)、[OSDI 2018](https://www.usenix.org/conference/osdi18/technical-sessions)、[SREcon Americas 2019](https://www.usenix.org/conference/srecon19americas/program)、[UC Davis NetLab 组会档案](https://networks.cs.ucdavis.edu/FridayGroupMeeting.html)、[Stanford CS231n](https://cs231n.stanford.edu/2017/syllabus.html) 与 [Purdue 答辩档案](https://engineering.purdue.edu/gekcogrp/publications/theses/)。组会主题还选用适合逐步讲解的课程原稿，项目展示侧重工程项目与产品落地。各篇完整链接、主参考页、适用组件、设计方法和注意事项均在目录中。

在 apps/agent 执行 `python scripts/import-references.py` 后可打开 `data/references/index.html`，按主题查看代表页和原稿。PDF 适合查看静态布局，不保留可编辑的 PowerPoint 对象，部分内嵌视频或动画无法在预览中播放。仅提炼设计原则，不将原稿的图像、数据或文字当作用户内容来源。

## 学术汇报 · academic

- [Jeff Dean，WSDM 2009 主题报告，第 1、52 页](https://research.google.com/people/jeff/WSDM09-keynote.pdf#page=52)。封面交代研究对象，第 52 页将机器实物和规格说明放在同一页。标题居中，两栏承担不同任务，读者可以一边看图一边核对条目。
- [Praveen Tammana 等，SwitchPointer，USENIX NSDI 2018，第 1、68 页](https://www.usenix.org/sites/default/files/conference/protected-files/nsdi18_slides_tammana.pdf#page=68)。第 68 页按设计约束与处理方式分组，蓝色只用于少量重点。参见[会议记录](https://www.usenix.org/conference/nsdi18/presentation/tammana)。

生成时先交代研究问题、方法和证据，再说明能从结果推出什么。标题居中，首次比较通常把约六成宽度留给图表，后续同类页面可将短解读置于图下。页脚给出图表编号与素材名称。每页素材 ID 写入演讲者备注。不要将数字匹配视为语义审稿。

## 项目展示 · technology（别名 project）

- [Michael Dalton 等，Andromeda，USENIX NSDI 2018，第 1、2、25 页](https://www.usenix.org/sites/default/files/conference/protected-files/andromeda_nsdi18_slides.pdf#page=25)。先说系统目标。第 25 页把数据路径放在左侧大区，右侧解释各部分的作用。参见[会议记录](https://www.usenix.org/conference/nsdi18/presentation/dalton)。
- [Michio Honda 等，PASTE，USENIX NSDI 2018，第 1、23 页](https://www.usenix.org/sites/default/files/conference/protected-files/nsdi18_slides_honda.pdf#page=23)。第 23 页按实际执行过程组织图解，在旁边保留简短的关键解释。参见[会议记录](https://www.usenix.org/conference/nsdi18/presentation/honda)。

围绕用户问题、项目怎样运作、效果如何验证组织。数据或图片约占两栏净宽的 64%。深底封面、架构页与总结页配合浅青正文，优先把深色背景留给关键页。建议深色页占 30% 至 50%，实际比例取决于文稿长度与内容。主题只标为“项目展示”，不附加赛事或机构。

## 极简组会 · minimal

- [Robert Sedgewick 与 Kevin Wayne，Princeton COS 226 课程导论，2010，第 2、7 页](https://www.cs.princeton.edu/courses/archive/spr10/cos226/lectures/01-00Intro.pdf#page=7)。第 7 页以一个问题组织引用与例证，适合讲解单个概念。
- [同一课程的独立讲稿 Analysis of Algorithms，2010，讲义第 2、7 页](https://www.cs.princeton.edu/courses/archive/spr10/cos226/lectures/02-14Analysis-2x2.pdf#page=7)。原稿按四页一张排印。第 7 张讲义使用同一个例子逐步引入代码、操作和成本表。观察的是其中各张幻灯片，不沿用四合一打印版式。

组会主题保留一页一问、例子占主位和渐进讲解，简化为黑白与大留白。短结论通常在图表下方，连续展示时可换到图上方，不显示页码。长解释改为并排，避免强行挤小图表。

## 论文答辩 · defense

- [John Maheswaran，Yale 博士答辩，2015，第 1、2、6 页](https://www.cs.yale.edu/homes/maheswaran/slides.pdf#page=2)。封面明确课题和身份，路线页将背景、工作、评估和结论排成有顺序的论证，方法页以图为主。
- [Wes J. Lloyd，Colorado State 博士答辩，2014，作者存档讲义第 1、2、6 页](https://faculty.washington.edu/wlloyd/slides/DissertationLloydSlides.pdf#page=6)。研究问题单独提出，第 6 张讲义包含支持结论的指标图。采用其问题与证据的对应关系，不引入讲义的多页缩印和动画叠层。

课题在酒红色封面标题区居中，正文标题左对齐。章节导航跟随研究进程，短结论置于数据上方，页脚保留页码供答辩追问。只使用资料中已有的作者、机构和数据。酒红色为本项目选用的强调色。

## 规则与边界

[主题规则](src/design.ts)和[布局模块](src/layout.ts)内的字体大小、16:9 比例、留白数值、阈值和颜色是对中文场景的实现参数。参考材料中没有规定这些数值。主题风格影响大纲规划、版式、对齐和图文顺序。用户通过 `--theme` 指定主题时使用其选择；自动模式根据制作要求中的用途词匹配，未识别时用学术汇报。更换主题重新导出已有 JSON 时保留原文，只调整版式。
