from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("library", "0027_delete_libraryssoredemption"),
    ]

    operations = [
        migrations.AddField(
            model_name="loan",
            name="admin_reminder_date",
            field=models.DateField(blank=True, editable=False, null=True),
        ),
    ]
