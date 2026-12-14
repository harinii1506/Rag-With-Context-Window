"""Server-side editorial PDF exporter using ReportLab in CogniRAG's burgundy & cream identity."""

from __future__ import annotations

import html
import io
import json
import re
from datetime import datetime, timezone
from typing import Any

from reportlab.lib import colors
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (
    HRFlowable,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

BURGUNDY = colors.HexColor("#810B38")
CREAM = colors.HexColor("#F1E2D1")
CREAM_ELEVATED = colors.HexColor("#F8EFE5")
BEIGE = colors.HexColor("#DCC3AA")
WINE = colors.HexColor("#5A1720")
INK = colors.HexColor("#2A0A10")
MUTED = colors.HexColor("#75464E")


def _format_markdown_for_reportlab(text: str) -> str:
    """Safely escape text and convert lightweight Markdown bold/code/newlines for ReportLab Paragraph."""
    escaped = html.escape(text or "")
    # Bold **text**
    escaped = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", escaped)
    # Inline code `code`
    escaped = re.sub(r"`([^`]+?)`", r"<font name='Courier'>\1</font>", escaped)
    # Line breaks
    escaped = escaped.replace("\r\n", "\n").replace("\n", "<br/>")
    return escaped


def _format_date(iso_str: str) -> str:
    try:
        dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
        return dt.strftime("%B %d, %Y %H:%M UTC")
    except Exception:
        return iso_str


def build_conversation_pdf(
    *,
    conversation: dict[str, Any],
    workspace_name: str,
    messages: list[dict[str, Any]],
) -> bytes:
    """Render an actual conversation transcript with citations as a branded PDF."""
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=LETTER,
        leftMargin=0.7 * inch,
        rightMargin=0.7 * inch,
        topMargin=0.65 * inch,
        bottomMargin=0.65 * inch,
        title=f"CogniRAG - {conversation.get('title', 'Conversation')}",
        author="CogniRAG",
    )

    styles = getSampleStyleSheet()
    brand_title_style = ParagraphStyle(
        "CogniBrand",
        parent=styles["Heading1"],
        fontName="Helvetica-Bold",
        fontSize=16,
        leading=20,
        textColor=CREAM,
        spaceAfter=2,
    )
    brand_sub_style = ParagraphStyle(
        "CogniBrandSub",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=9,
        leading=12,
        textColor=BEIGE,
    )
    title_style = ParagraphStyle(
        "ConvTitle",
        parent=styles["Heading1"],
        fontName="Helvetica-Bold",
        fontSize=15,
        leading=19,
        textColor=WINE,
        spaceBefore=10,
        spaceAfter=4,
    )
    meta_style = ParagraphStyle(
        "ConvMeta",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=9,
        leading=13,
        textColor=MUTED,
        spaceAfter=12,
    )
    role_user_style = ParagraphStyle(
        "RoleUser",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=9,
        leading=12,
        textColor=BURGUNDY,
        spaceAfter=3,
    )
    role_ai_style = ParagraphStyle(
        "RoleAI",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=9,
        leading=12,
        textColor=WINE,
        spaceAfter=3,
    )
    body_style = ParagraphStyle(
        "MsgBody",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=10,
        leading=14.5,
        textColor=INK,
    )
    citation_header_style = ParagraphStyle(
        "CiteHeader",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=8.5,
        leading=11,
        textColor=BURGUNDY,
        spaceBefore=6,
        spaceAfter=3,
    )
    citation_item_style = ParagraphStyle(
        "CiteItem",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=8.5,
        leading=12,
        textColor=WINE,
        leftIndent=8,
        spaceAfter=3,
    )

    story: list[Any] = []

    # Branded Burgundy Header Banner
    banner = Table(
        [
            [
                Paragraph("CogniRAG", brand_title_style),
                Paragraph(
                    f"AI Assistant with Your Knowledge<br/>Workspace: {html.escape(workspace_name)}",
                    brand_sub_style,
                ),
            ]
        ],
        colWidths=[2.3 * inch, 4.8 * inch],
    )
    banner.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), BURGUNDY),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 14),
                ("RIGHTPADDING", (0, 0), (-1, -1), 14),
                ("TOPPADDING", (0, 0), (-1, -1), 12),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 12),
            ]
        )
    )
    story.append(banner)

    story.append(Paragraph(html.escape(conversation.get("title") or "Untitled Conversation"), title_style))
    meta_line = (
        f"Exported: {_format_date(datetime.now(timezone.utc).isoformat())} &nbsp;|&nbsp; "
        f"Created: {_format_date(conversation.get('created_at', ''))} &nbsp;|&nbsp; "
        f"Model: {html.escape(conversation.get('model', 'gemini-3.5-flash-lite'))}"
    )
    story.append(Paragraph(meta_line, meta_style))
    story.append(HRFlowable(width="100%", thickness=1, color=BEIGE, spaceAfter=12))

    if not messages:
        story.append(Paragraph("This conversation has no messages yet.", body_style))
    else:
        for msg in messages:
            is_user = msg.get("role") == "user"
            role_label = "USER QUESTION" if is_user else "COGNIRAG RESPONSE"
            bg_color = CREAM_ELEVATED if is_user else CREAM
            border_color = BEIGE if is_user else BURGUNDY

            cell_items: list[Any] = [
                Paragraph(role_label, role_user_style if is_user else role_ai_style),
                Paragraph(_format_markdown_for_reportlab(msg.get("content") or ""), body_style),
            ]

            raw_sources = msg.get("sources")
            if raw_sources is None and msg.get("sources_json"):
                try:
                    raw_sources = json.loads(msg["sources_json"])
                except Exception:
                    raw_sources = []

            if not is_user and raw_sources:
                cell_items.append(Paragraph("SOURCE CITATIONS", citation_header_style))
                for idx, src in enumerate(raw_sources, start=1):
                    fname = html.escape(str(src.get("filename") or "Document"))
                    page_num = src.get("page_number")
                    section = src.get("section_label")
                    if page_num is not None:
                        loc = f"Page {page_num}"
                    else:
                        loc = html.escape(str(section or "Section"))
                    snippet = html.escape(str(src.get("snippet") or ""))
                    cell_items.append(
                        Paragraph(
                            f"<b>[{idx}] {fname}</b> ({loc}): <i>{snippet}</i>",
                            citation_item_style,
                        )
                    )

            card = Table([[cell_items]], colWidths=[7.1 * inch])
            card.setStyle(
                TableStyle(
                    [
                        ("BACKGROUND", (0, 0), (-1, -1), bg_color),
                        ("BOX", (0, 0), (-1, -1), 0.75, border_color),
                        ("LEFTPADDING", (0, 0), (-1, -1), 11),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 11),
                        ("TOPPADDING", (0, 0), (-1, -1), 9),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 9),
                    ]
                )
            )
            story.append(card)
            story.append(Spacer(1, 10))

    doc.build(story)
    return buffer.getvalue()
