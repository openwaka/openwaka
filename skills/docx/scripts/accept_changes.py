"""Accept all tracked changes in a DOCX file using LibreOffice.

Setall adaptation: isolate the profile and publish the clean copy only after LibreOffice succeeds.
"""

import argparse
import shutil
import subprocess
import tempfile
from pathlib import Path

from office.soffice import (
    disable_external_links_in_profile,
    get_soffice_env,
    sanitize_office_input,
)

ACCEPT_CHANGES_MACRO = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE script:module PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "module.dtd">
<script:module xmlns:script="http://openoffice.org/2000/script" script:name="Module1" script:language="StarBasic">
    Sub AcceptAllTrackedChanges()
        Dim document As Object
        Dim dispatcher As Object

        document = ThisComponent.CurrentController.Frame
        dispatcher = createUnoService("com.sun.star.frame.DispatchHelper")

        dispatcher.executeDispatch(document, ".uno:AcceptAllTrackedChanges", "", 0, Array())
        ThisComponent.store()
        ThisComponent.close(True)
    End Sub
</script:module>"""


def accept_changes(
    input_file: str,
    output_file: str,
) -> tuple[None, str]:
    input_path = Path(input_file)
    output_path = Path(output_file)

    if not input_path.exists():
        return None, f"Error: Input file not found: {input_file}"

    if not input_path.suffix.lower() == ".docx":
        return None, f"Error: Input file is not a DOCX file: {input_file}"

    try:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=output_path.parent) as tmp, tempfile.TemporaryDirectory(prefix="lo_profile_") as profile_dir:
            directory = Path(tmp).resolve()
            staged = directory / "document.docx"
            shutil.copy2(input_path, staged)
            sanitized = sanitize_office_input(str(staged), directory / "sanitized", allow_legacy_ole2=False)
            if sanitized != str(staged):
                shutil.copy2(sanitized, staged)
            profile = Path(profile_dir).resolve()
            command = ["soffice", "--headless", "--norestore", f"-env:UserInstallation={profile.as_uri()}"]
            options = {"capture_output": True, "text": True, "check": True, "env": get_soffice_env()}
            subprocess.run([*command, "--terminate_after_init"], timeout=30, **options)
            disable_external_links_in_profile(profile)
            macro = profile / "user/basic/Standard/Module1.xba"
            macro.write_text(ACCEPT_CHANGES_MACRO, encoding="utf-8")
            subprocess.run(
                [*command, "vnd.sun.star.script:Standard.Module1.AcceptAllTrackedChanges?language=Basic&location=application", str(staged)],
                timeout=60, **options,
            )
            staged.replace(output_path)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        return None, f"Error: Could not accept tracked changes: {error}"

    return None, f"Successfully accepted all tracked changes: {input_file} -> {output_file}"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="Accept all tracked changes in a DOCX file"
    )
    parser.add_argument("input_file", help="Input DOCX file with tracked changes")
    parser.add_argument(
        "output_file", help="Output DOCX file (clean, no tracked changes)"
    )
    args = parser.parse_args()

    _, message = accept_changes(args.input_file, args.output_file)
    print(message)

    if "Error" in message:
        raise SystemExit(1)
