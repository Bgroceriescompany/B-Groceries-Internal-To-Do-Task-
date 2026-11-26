from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.pdfgen import canvas
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak, KeepTogether
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.enums import TA_LEFT
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.pagesizes import A4
from pypdf import PdfReader

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'output' / 'pdf' / 'Bgroceries_User_Introduction.pdf'
OUT.parent.mkdir(parents=True, exist_ok=True)
pdfmetrics.registerFont(TTFont('Arial', 'C:/Windows/Fonts/arial.ttf'))
pdfmetrics.registerFont(TTFont('Arial-Bold', 'C:/Windows/Fonts/arialbd.ttf'))
pdfmetrics.registerFontFamily('Arial', normal='Arial', bold='Arial-Bold', italic='Arial', boldItalic='Arial-Bold')
GREEN = colors.HexColor('#196443')
INK = colors.HexColor('#17382B')
TEXT = colors.HexColor('#33443C')
PALE = colors.HexColor('#EDF5EF')
LINE = colors.HexColor('#D9E6DD')
MUTED = colors.HexColor('#62736A')
W, H = A4
styles = getSampleStyleSheet()
styles.add(ParagraphStyle(name='HeroGuide', fontName='Arial-Bold', fontSize=27, leading=32, textColor=INK, spaceAfter=12))
styles.add(ParagraphStyle(name='SubGuide', fontName='Arial', fontSize=12, leading=18, textColor=MUTED, spaceAfter=17))
styles.add(ParagraphStyle(name='SectionGuide', fontName='Arial-Bold', fontSize=14, leading=18, textColor=GREEN, spaceBefore=16, spaceAfter=9))
styles.add(ParagraphStyle(name='BodyGuide', fontName='Arial', fontSize=10.3, leading=15.5, textColor=TEXT, spaceAfter=9))
styles.add(ParagraphStyle(name='SmallGuide', fontName='Arial', fontSize=9, leading=13, textColor=TEXT, spaceAfter=5))
styles.add(ParagraphStyle(name='CellGuide', fontName='Arial', fontSize=9.3, leading=13.5, textColor=TEXT))
styles.add(ParagraphStyle(name='CellHeadGuide', fontName='Arial-Bold', fontSize=9.3, leading=13.5, textColor=colors.white))
styles.add(ParagraphStyle(name='CodeGuide', fontName='Courier', fontSize=9.2, leading=15, textColor=INK, spaceAfter=7))
story = []

def p(text, style='BodyGuide'):
    return Paragraph(text, styles[style])

def add(text, style='BodyGuide'):
    story.append(p(text, style))

def heading(text):
    add(text, 'SectionGuide')

def step(n, title, body):
    story.append(KeepTogether([p(f'{n:02d}  {title}', 'SectionGuide'), p(body)]))

def box(title, body):
    t = Table([[p(title, 'SectionGuide')], [p(body, 'SmallGuide')]], colWidths=[W - 104])
    t.setStyle(TableStyle([('BACKGROUND', (0,0),(-1,-1),PALE), ('LEFTPADDING',(0,0),(-1,-1),14), ('RIGHTPADDING',(0,0),(-1,-1),14), ('TOPPADDING',(0,0),(-1,0),0), ('BOTTOMPADDING',(0,-1),(-1,-1),12)]))
    story.append(Spacer(1,8))
    story.append(t)

def table(headers, rows, widths):
    data = [[p(h, 'CellHeadGuide') for h in headers]] + [[p(c, 'CellGuide') for c in row] for row in rows]
    t = Table(data, colWidths=widths, repeatRows=1, hAlign='LEFT')
    t.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),GREEN), ('ROWBACKGROUNDS',(0,1),(-1,-1),[colors.white, PALE]), ('VALIGN',(0,0),(-1,-1),'TOP'), ('LEFTPADDING',(0,0),(-1,-1),10), ('RIGHTPADDING',(0,0),(-1,-1),10), ('TOPPADDING',(0,0),(-1,-1),9), ('BOTTOMPADDING',(0,0),(-1,-1),9), ('LINEBELOW',(0,-1),(-1,-1),0.6,LINE)]))
    story.append(t)

def page(title, subtitle):
    if story:
        story.append(PageBreak())
    add(title, 'HeroGuide')
    add(subtitle, 'SubGuide')

def furniture(c, doc):
    c.saveState()
    c.setFillColor(GREEN)
    c.rect(0, H-9, W, 9, fill=1, stroke=0)
    c.setFont('Arial-Bold', 9)
    c.drawString(44, H-40, 'B\u2019GROCERIES')
    c.setFillColor(MUTED)
    c.setFont('Arial', 8)
    c.drawRightString(W-44, H-40, 'PERFORMANCE & ACCOUNTABILITY  /  USER GUIDE')
    c.setStrokeColor(LINE)
    c.line(44, 43, W-44, 43)
    c.setFont('Arial', 8)
    c.drawString(44, 28, 'Introduction  |  26 November 2026')
    c.drawRightString(W-44, 28, f'{doc.page} / 4')
    c.restoreState()

page('Your first steps', 'A practical introduction to assigning work, reviewing results, and tracking performance.')
add('B\u2019GROCERIES brings team tasks, deadlines, approvals, and KPIs into one workspace. Start by signing in, then follow the pages available for your role.')
box('The daily workflow', '<b>Assign a task</b> &gt; <b>Start work</b> &gt; <b>Submit for review</b> &gt; <b>Approve or request changes</b> &gt; <b>Check performance</b>')
step(1, 'Open the application', 'For this local setup, open <link href="http://localhost:5173" color="#196443">http://localhost:5173</link> while the frontend and backend are running. For a hosted installation, use the web address supplied by your administrator.')
step(2, 'Sign in', 'Use the email and password provided by your administrator. If this is the first administrator account, the person who installed the app can find its initial credentials in <b>backend/.env</b>. Do not share that file with team members.')
step(3, 'Replace a temporary password', 'New team members receive a temporary password. On first sign-in, enter it again, choose and confirm a new password with <b>at least 12 characters</b>, then sign in with the new password.')
heading('Know your access')
table(['Role', 'Typical work'], [
    ['Administrator', 'Set up departments, accounts, and module access; manage work across the organization.'],
    ['Director', 'Assign and review work across the organization; access reports where enabled.'],
    ['Department Manager', 'Assign and review work within the department.'],
    ['Employee', 'Work on assigned tasks, submit evidence, and check personal KPIs.'],
], [135, W-223])
add('Your role and department limit the records you can see. Module settings also determine which pages appear.', 'SmallGuide')

page('Set up and assign work', 'For administrators, directors, and department managers, according to their access.')
step(1, 'Create departments', '<b>Administrator or director:</b> open <b>Departments &gt; Add department</b> and add the teams you need. Departments connect people, assignments, and performance results.')
step(2, 'Add team members', '<b>Administrator:</b> open <b>Team members &gt; Add team member</b>. Enter the person\u2019s name, email, job position, department, and access role. Save the account and privately share its temporary password, which is displayed once.')
box('Job position and access role', 'A <b>job position</b>, such as Cashier, describes the person\u2019s work and groups results in KPI by position. An <b>access role</b>, such as Employee, determines permissions. Administrators can adjust page access in <b>Team members &gt; Manage roles</b>.')
step(3, 'Create a clear task', 'Open <b>Tasks &gt; Create task</b>. Give it a specific title and describe what a successful result looks like. Choose the department and an active assignee in that department.')
table(['Field', 'What to enter'], [
    ['Due date', 'The deadline for completing and reviewing the work.'],
    ['Priority', 'How urgently the task needs attention.'],
    ['KPI weight', 'The task\u2019s contribution to the weighted performance score.'],
    ['Recurrence', 'For repeating work, the interval in days.'],
], [120, W-208])
step(4, 'Save and follow progress', 'A new task starts in <b>To do</b>, and the assignee receives an in-app notification. Use the task detail window to check its status, deadline, evidence, review decisions, and history.')
add('<b>Example:</b> \u201cCheck the freezer temperature\u201d with a clear recording requirement, assigned employee, and deadline is easier to complete and review than \u201cCheck freezer.\u201d', 'SmallGuide')

page('Complete and review tasks', 'For employees and the people who approve their work.')
heading('As the assignee')
add('<b>1. Find your work.</b> Open <b>Tasks</b>. Use <b>Table</b> for a searchable list or <b>Board</b> for cards grouped by status. Select a task to read its instructions and deadline.')
add('<b>2. Start work.</b> Select <b>Start work</b> to move the task to <b>In progress</b>. Complete the work described in the task.')
add('<b>3. Add evidence.</b> Attach supporting files where useful. Accepted formats are <b>PDF, PNG, and JPEG</b>. The local installation accepts up to <b>10 MB per file</b>; the Vercel installation uses a <b>4 MB</b> limit.')
add('<b>4. Submit.</b> Select <b>Submit for review</b>. The task moves to <b>In review</b> and eligible reviewers are notified. Submission alone does not count as approval.')
heading('As the reviewer')
add('Open <b>Approvals &gt; In review</b>, select the task, and check the instructions, evidence, and outcome. A manager, director, or administrator must review <b>another person\u2019s work</b> within their permitted scope.')
table(['Decision', 'What happens next'], [
    ['Approve', 'The task is complete and counts toward approved-task KPIs. The reviewer and decision are recorded.'],
    ['Request changes', 'The assignee is notified. They read the feedback, start work again, correct it, and resubmit.'],
], [120, W-208])
heading('Find completed work later')
add('Open <b>Approvals &gt; Approved</b>, search by title, and reopen the task to see its attachments, decisions, and history. Use <b>Changes requested</b> to find work awaiting corrections.')
box('Keep the review loop clear', 'Add a specific comment when requesting changes. Explain what needs fixing so the assignee knows what to deliver next. Check <b>Notifications</b> for assignment and review updates, and mark notices read after reviewing them.')
add('For recurring tasks, the scheduled worker creates the next occurrence after approval. The worker must be running for this automation.', 'SmallGuide')

page('Read results and get help', 'Use performance figures to follow outcomes and improve the next cycle of work.')
heading('Where to look')
add('<b>Overview:</b> visible tasks, deadlines, statuses, and department performance.<br/><b>Performance &gt; My KPI:</b> your assigned workload and results.<br/><b>Performance &gt; KPI by position:</b> results grouped by current job title.<br/><b>Reports:</b> select an available module and export PDF, XLSX, or CSV.')
table(['Measure', 'How to read it'], [
    ['Completion rate', 'Approved tasks / all visible tasks x 100.'],
    ['On-time completion', 'Tasks approved by their deadline / all approved tasks x 100.'],
    ['Weighted score', 'Weight of approved tasks / weight of all visible tasks x 100.'],
    ['Overdue', 'Tasks past their deadline that are still awaiting completion.'],
], [140, W-228])
add('Percentages round to whole numbers; a zero denominator gives 0%. On-time results use the <b>approval time</b>, so allow time for review before the deadline.', 'SmallGuide')
heading('Make the workspace comfortable')
add('Open <b>Settings</b> to change your password, choose Header or Sidebar navigation, or switch Light/Dark appearance. Use the language control to switch English/Khmer. Appearance and language preferences are saved in your browser.')
heading('Common questions')
add('<b>A page or task is missing?</b> Ask your administrator to check your role, department, and module access.<br/><b>You cannot approve your own task?</b> Ask an authorized independent reviewer.<br/><b>Reminders or recurring tasks are missing?</b> Ask the operator to check Redis and the scheduled worker.')
box('For the person running this local app', 'From the project root, run <b>npm run setup:local</b> for the Windows PostgreSQL setup. Start the API with <b>npm run dev:backend</b> and the frontend in another terminal with <b>npm run dev:frontend</b>. If already running, leave those processes in place. With Redis available, start scheduled work using <b>npm run dev:worker</b>.<br/><br/>API health: <link href="http://localhost:4000/health" color="#196443">http://localhost:4000/health</link>. Full setup details: <b>backend/README.md</b>.')
add('Prepared from this project\u2019s user instructions and current upload configuration. No account passwords or business records are included.', 'SmallGuide')

doc = SimpleDocTemplate(str(OUT), pagesize=A4, rightMargin=44, leftMargin=44, topMargin=68, bottomMargin=61, title='Bgroceries - Introduction and User Guide', author='Bgroceries', subject='Getting started, tasks, approvals, KPIs, and reports')
doc.build(story, onFirstPage=furniture, onLaterPages=furniture)
reader = PdfReader(str(OUT))
assert len(reader.pages) == 4, f'Expected 4 pages, got {len(reader.pages)}'
for i, page_obj in enumerate(reader.pages, 1):
    text = page_obj.extract_text()
    assert text and f'{i} / 4' in text
    print(f'Page {i}: {len(text)} characters')
print(OUT)
